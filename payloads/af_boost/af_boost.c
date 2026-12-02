/* AF-Boost v5.0 Final Release: af_boost.s5p (strict FAT32 8.3)
 *
 * Minimalist, rock-solid SD-Card Streaming AF Model Switcher & Auto-Logger
 * for Panasonic LUMIX DC-S5 (MC801 V2.90) under LumiMod/Luminol ABI v2.
 *
 * Features (Zero NAND writes, Zero-FPU, 100% Redline-Clean):
 *   1. One-click switch between Enhanced SD Models (V4 Ultimate 6-Class + V3 Final Portrait)
 *      and 100% Stock NAND Models, with live DRAM hardware anchor verification.
 *   2. Read-only CEVA-XM4 telemetry hook @ 0x067D1830 (NEVER mutates ceva_raw slots,
 *      preserving 100% native Panasonic DFD tracking stability & speed).
 *   3. Automatic split-file quantitative logging:
 *      - Stock Baseline  -> A:\MODS\AF\BENCH_ST.CSV
 *      - Enhanced Model  -> A:\MODS\AF\BENCH_US.CSV
 *      - Side-by-Side    -> A:\MODS\AF\COMPARE.TXT (auto-written once both exist)
 */
#include <stddef.h>
#include <stdint.h>
#include "s5_plugin_abi.h"
#include "common/s5_common.h"

#define FOURCC_AFBS                 0x53424641u /* "AFBS" */

/* Verified MC801 V2.90 03_program.bin addresses (ALL outside 49 redlines) */
#define VA_POWER_OFF_DRAM_SLEEP     0x0644F9BEu
#define VA_HM_D_NW_CALLSITE         0x067E077Au /* bl #0x068099b6 (6-class) */
#define VA_HM_D_NW_SNG_CALLSITE     0x067E07A6u /* bl #0x068099b6 (portrait) */
#define VA_NAND_LOAD_FUNC           0x068099B6u
#define VA_AI_MODEL_STATE           0x08AA7AD8u /* [+0x0C]=hm_d_nw, [+0x10]=hm_d_nw_sng */
#define VA_CEVA_INFER_FUNC          0x067D1830u /* push {r4-r6, lr}; movs r6, r0 */
#define CEVA_INFER_HW0_STOCK        0xB570u
#define CEVA_INFER_HW1_STOCK        0x0006u
#define VA_RTOS_SYSTIM_MS           0x08AB6394u /* 1,000 Hz 1 ms monotonic counter */
#define VA_FOCUS_DIST_MM            0x08B46B54u /* u32 lens focus distance in mm */
#define VA_LIVE_FPS                 0x08B44240u /* u32: 60 or 120 fps */

#define ROM_HM_D_NW                 0x43E00000u
#define ROM_HM_D_NW_SNG             0x44200000u
#define CDNN_MODEL_BYTES            0x00400000u /* 4 MiB */
#define CDNN_MAGIC                  0x4E4E4443u /* "CDNN" */
#define CDNN_MAX_VER_FIELD          0x01D08000u
#define CDNN_CLASSES_MULTI          6u
#define CDNN_CLASSES_SNG            2u
#define STREAM_CHUNK_BYTES          (32u * 1024u)
#define STREAM_YIELD_EVERY          (256u * 1024u)
#define AUTO_LOG_INTERVAL_FRAMES    150u        /* auto-flush every ~5s of AF */

#define OFF_ANCHOR_MULTI            0x0033B200u
#define F32_BITS_0_75               0x3F400000u /* V4 Ultimate (0.75f) */
#define F32_BITS_3_00               0x40400000u /* Stock V2.90 (3.00f) */
#define S5_AF_MAX_DETS              60u
#define MIN_SCORE_Q16               13107u      /* 0.20 */

typedef struct {
    uint32_t cls;
    uint32_t x;
    uint32_t y;
    uint32_t w;
    uint32_t h;
    uint32_t score_q16;
} S5CevaRawDet;

typedef int  (*nand_load_fn)(uint32_t rom_addr, void *dst_buf, uint32_t size);
typedef int  (*ceva_infer_fn)(void *req, void *ceva_raw, void *cb);
typedef void (*power_off_fn)(void);

typedef struct {
    uint32_t frames;
    uint32_t det_frames;
    uint32_t eye_frames;
    uint32_t conf_sum;
    uint32_t jitter_sum_x10;
    uint32_t breath_sum_x10;
    uint32_t jitter_cnt;
    uint32_t dropouts;
    uint32_t dsp_ms_sum;
    uint8_t  prev_valid;
    uint8_t  prev_cls;
    int32_t  prev_cx, prev_cy, prev_w, prev_h;
    uint32_t focus_reversals;
    int8_t   focus_dir;
    uint32_t prev_focus_mm;
    uint8_t  af_active;
    uint8_t  af_locked;
    uint8_t  af_stable_cnt;
    uint32_t af_start_ms;
    uint32_t lock_ms_last;
    uint32_t lock_ms_min;
    uint32_t lock_ms_sum;
    uint32_t lock_count;
    uint32_t last_auto_flush_frame;
} S5AfMetrics;

typedef struct {
    uint8_t  valid;
    uint8_t  dram_fp;
    uint32_t frames;
    uint32_t det_pct;
    uint32_t eye_pct;
    uint32_t conf_pct;
    uint32_t jit_x10;
    uint32_t breath_x10;
    uint32_t dropouts;
    uint32_t reversals;
    uint32_t lock_avg_ms;
    uint32_t lock_min_ms;
    uint32_t dsp_avg_ms;
    uint32_t fps;
} S5AfSnap;

static const S5CoreApi *s_api            = 0;
static S5KvHandle       s_kv             = S5_KV_INVALID_HANDLE;
static S5HookId         s_hk_multi       = S5_HOOK_INVALID_ID;
static nand_load_fn     s_next_multi     = 0;
static S5HookId         s_hk_sng         = S5_HOOK_INVALID_ID;
static nand_load_fn     s_next_sng       = 0;
static S5HookId         s_hk_ceva        = S5_HOOK_INVALID_ID;
static ceva_infer_fn    s_next_ceva      = 0;
static S5HookId         s_hk_power_off   = S5_HOOK_INVALID_ID;
static power_off_fn     s_next_power_off = 0;

static uint8_t          s_has_stream_api = 0u;
static uint8_t          s_deinited       = 0u;
static int32_t          s_model_enable   = 1; /* 1=Enhanced SD, 0=Stock NAND */
static int32_t          s_auto_log       = 1; /* 1=Auto write BENCH_ST/US.CSV */

static S5AfMetrics      s_bm;
static S5AfSnap         s_snap_stock;
static S5AfSnap         s_snap_ours;
static char             s_io_buf[1024];

/* ============================================================================
 * Helpers
 * ============================================================================ */

static uint32_t rd_le32(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static uint16_t rd_le16(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}
static uint32_t rd_code32_safe(uint32_t va) {
    return (uint32_t)s5_mmio_rd16(va) | ((uint32_t)s5_mmio_rd16(va + 2u) << 16);
}
static int valid_dram_ptr(uint32_t addr) {
    return (addr >= 0x04000000u && addr < 0xC0000000u && (addr & 3u) == 0u) ? 1 : 0;
}
static uint8_t probe_dram_fp(void) {
    volatile uint32_t *st = (volatile uint32_t *)(uintptr_t)VA_AI_MODEL_STATE;
    uint32_t p = st[3];
    if (!valid_dram_ptr(p) || s5_mmio_rd32(p) != CDNN_MAGIC) return 0u;
    uint32_t w = s5_mmio_rd32(p + OFF_ANCHOR_MULTI);
    if (w == F32_BITS_0_75) return 2u; /* V4 Enhanced */
    if (w == F32_BITS_3_00) return 1u; /* Stock V2.90 */
    return 0u;
}
static const char *fp_name(uint8_t fp) {
    if (fp == 2u) return "V4_ULTIMATE_0.75";
    if (fp == 1u) return "STOCK_V29_3.00";
    return "UNKNOWN";
}
static void append_x10(char *buf, uint32_t *pos, uint32_t cap, uint32_t v_x10) {
    s5_str_append_u32(buf, pos, cap, v_x10 / 10u);
    s5_str_append(buf, pos, cap, ".");
    s5_str_append_u32(buf, pos, cap, v_x10 % 10u);
}

/* ============================================================================
 * Streaming SD-Card CDNN Loader
 * ============================================================================ */

static int stream_cdnn_from_path(const char *path, void *dst_buf, uint32_t size,
                                 uint16_t expected_classes) {
    uint8_t hdr[64];
    uint32_t fd = 0u;
    uint8_t *out = (uint8_t *)dst_buf;
    if (!s_api || !s_has_stream_api || !dst_buf || size != CDNN_MODEL_BYTES) return -1;
    if (s_api->file_open(path, S5_FOPEN_READ, &fd) != 0) return -2;

    if (s_api->file_read(fd, hdr, (uint32_t)sizeof(hdr)) != (uint32_t)sizeof(hdr) ||
        rd_le32(&hdr[0]) != CDNN_MAGIC ||
        rd_le32(&hdr[12]) > CDNN_MAX_VER_FIELD ||
        rd_le16(&hdr[16]) != expected_classes) {
        s_api->file_close(fd);
        return -3;
    }
    for (uint32_t i = 0u; i < 64u; ++i) out[i] = hdr[i];
    uint32_t off = 64u, since_yield = 0u;
    while (off < size) {
        uint32_t rem = size - off;
        uint32_t chunk = (rem > STREAM_CHUNK_BYTES) ? STREAM_CHUNK_BYTES : rem;
        uint32_t n = s_api->file_read(fd, out + off, chunk);
        if (n == 0u) break;
        off += n;
        since_yield += n;
        if (since_yield >= STREAM_YIELD_EVERY && s_api->yield_ms) {
            since_yield = 0u;
            s_api->yield_ms(1u);
        }
    }
    s_api->file_close(fd);
    if (off != size) return -4;
    if (s_api->dcache_clean_inv) s_api->dcache_clean_inv((uint32_t)(uintptr_t)dst_buf, size);
    return 0;
}

static int handle_model_load(uint32_t rom_addr, void *dst_buf, uint32_t size,
                             nand_load_fn next_fn, uint32_t exp_rom, uint16_t exp_cls,
                             const char *pa, const char *pb) {
    if (!s_deinited && s_model_enable && s_has_stream_api &&
        rom_addr == exp_rom && size == CDNN_MODEL_BYTES && dst_buf) {
        if (stream_cdnn_from_path(pa, dst_buf, size, exp_cls) == 0) return 0;
        if (stream_cdnn_from_path(pb, dst_buf, size, exp_cls) == 0) return 0;
    }
    return next_fn ? next_fn(rom_addr, dst_buf, size) : -1;
}

static int hook_load_hm_d_nw(uint32_t rom, void *dst, uint32_t sz) {
    return handle_model_load(rom, dst, sz, s_next_multi, ROM_HM_D_NW, CDNN_CLASSES_MULTI,
                             "A:\\MODS\\AF\\HM_D_NW.BIN", "B:\\MODS\\AF\\HM_D_NW.BIN");
}
static int hook_load_hm_d_nw_sng(uint32_t rom, void *dst, uint32_t sz) {
    return handle_model_load(rom, dst, sz, s_next_sng, ROM_HM_D_NW_SNG, CDNN_CLASSES_SNG,
                             "A:\\MODS\\AF\\HM_SNG.BIN", "B:\\MODS\\AF\\HM_SNG.BIN");
}

/* ============================================================================
 * Auto-Logger (BENCH_ST.CSV / BENCH_US.CSV / COMPARE.TXT)
 * ============================================================================ */

static int write_text_dual(const char *rel, const char *data, uint32_t len) {
    if (!s_api || !s_has_stream_api || !s_api->file_write) return -1;
    char p[48];
    uint32_t fd = 0u;
    for (uint32_t d = 0u; d < 2u; ++d) {
        uint32_t pos = 0u;
        p[0] = '\0';
        s5_str_append(p, &pos, sizeof(p), d == 0u ? "A:\\" : "B:\\");
        s5_str_append(p, &pos, sizeof(p), rel);
        if (s_api->file_open(p, S5_FOPEN_WRITE | S5_FOPEN_MKDIR, &fd) == 0) {
            (void)s_api->file_write(fd, data, len);
            s_api->file_close(fd);
            return 0;
        }
    }
    return -1;
}

static void capture_snap(S5AfSnap *sn, uint8_t fp) {
    uint32_t f = s_bm.frames ? s_bm.frames : 1u;
    sn->valid       = 1u;
    sn->dram_fp     = fp;
    sn->frames      = s_bm.frames;
    sn->det_pct     = (s_bm.det_frames * 100u) / f;
    sn->eye_pct     = (s_bm.eye_frames * 100u) / f;
    sn->conf_pct    = s_bm.det_frames ? (s_bm.conf_sum / s_bm.det_frames) : 0u;
    sn->jit_x10     = s_bm.jitter_cnt ? (s_bm.jitter_sum_x10 / s_bm.jitter_cnt) : 0u;
    sn->breath_x10  = s_bm.jitter_cnt ? (s_bm.breath_sum_x10 / s_bm.jitter_cnt) : 0u;
    sn->dropouts    = s_bm.dropouts;
    sn->reversals   = s_bm.focus_reversals;
    sn->lock_avg_ms = s_bm.lock_count ? (s_bm.lock_ms_sum / s_bm.lock_count) : 0u;
    sn->lock_min_ms = s_bm.lock_ms_min;
    sn->dsp_avg_ms  = s_bm.dsp_ms_sum / f;
    sn->fps         = s5_mmio_rd32(VA_LIVE_FPS);
}

static void write_compare_txt(void) {
    if (!s_snap_stock.valid || !s_snap_ours.valid) return;
    uint32_t pos = 0u, cap = (uint32_t)sizeof(s_io_buf);
    s_io_buf[0] = '\0';
    s5_str_append(s_io_buf, &pos, cap, "=== LUMIX DC-S5 AF Quantitative A/B Report ===\r\n");
    s5_str_append(s_io_buf, &pos, cap, "Metric                  | STOCK (BENCH_ST) | OURS (BENCH_US)\r\n");
    s5_str_append(s_io_buf, &pos, cap, "------------------------+------------------+-----------------\r\n");
    s5_str_append(s_io_buf, &pos, cap, "DRAM Anchor Fingerprint | "); s5_str_append(s_io_buf, &pos, cap, fp_name(s_snap_stock.dram_fp));
    s5_str_append(s_io_buf, &pos, cap, " | "); s5_str_append(s_io_buf, &pos, cap, fp_name(s_snap_ours.dram_fp)); s5_str_append(s_io_buf, &pos, cap, "\r\n");
    s5_str_append(s_io_buf, &pos, cap, "Evaluated Frames        | "); s5_str_append_u32(s_io_buf, &pos, cap, s_snap_stock.frames);
    s5_str_append(s_io_buf, &pos, cap, " | "); s5_str_append_u32(s_io_buf, &pos, cap, s_snap_ours.frames); s5_str_append(s_io_buf, &pos, cap, "\r\n");
    s5_str_append(s_io_buf, &pos, cap, "Subject Det Rate (%)    | "); s5_str_append_u32(s_io_buf, &pos, cap, s_snap_stock.det_pct);
    s5_str_append(s_io_buf, &pos, cap, "% | "); s5_str_append_u32(s_io_buf, &pos, cap, s_snap_ours.det_pct); s5_str_append(s_io_buf, &pos, cap, "%\r\n");
    s5_str_append(s_io_buf, &pos, cap, "Eye Lock Rate (%)       | "); s5_str_append_u32(s_io_buf, &pos, cap, s_snap_stock.eye_pct);
    s5_str_append(s_io_buf, &pos, cap, "% | "); s5_str_append_u32(s_io_buf, &pos, cap, s_snap_ours.eye_pct); s5_str_append(s_io_buf, &pos, cap, "%\r\n");
    s5_str_append(s_io_buf, &pos, cap, "Center Jitter (px)      | "); append_x10(s_io_buf, &pos, cap, s_snap_stock.jit_x10);
    s5_str_append(s_io_buf, &pos, cap, " px | "); append_x10(s_io_buf, &pos, cap, s_snap_ours.jit_x10); s5_str_append(s_io_buf, &pos, cap, " px\r\n");
    s5_str_append(s_io_buf, &pos, cap, "ROI Scale Breath (px)   | "); append_x10(s_io_buf, &pos, cap, s_snap_stock.breath_x10);
    s5_str_append(s_io_buf, &pos, cap, " px | "); append_x10(s_io_buf, &pos, cap, s_snap_ours.breath_x10); s5_str_append(s_io_buf, &pos, cap, " px\r\n");
    s5_str_append(s_io_buf, &pos, cap, "DFD Hunting Reversals   | "); s5_str_append_u32(s_io_buf, &pos, cap, s_snap_stock.reversals);
    s5_str_append(s_io_buf, &pos, cap, " | "); s5_str_append_u32(s_io_buf, &pos, cap, s_snap_ours.reversals); s5_str_append(s_io_buf, &pos, cap, "\r\n");
    s5_str_append(s_io_buf, &pos, cap, "AF Lock Avg / Min (ms)  | "); s5_str_append_u32(s_io_buf, &pos, cap, s_snap_stock.lock_avg_ms);
    s5_str_append(s_io_buf, &pos, cap, "/"); s5_str_append_u32(s_io_buf, &pos, cap, s_snap_stock.lock_min_ms);
    s5_str_append(s_io_buf, &pos, cap, " ms | "); s5_str_append_u32(s_io_buf, &pos, cap, s_snap_ours.lock_avg_ms);
    s5_str_append(s_io_buf, &pos, cap, "/"); s5_str_append_u32(s_io_buf, &pos, cap, s_snap_ours.lock_min_ms); s5_str_append(s_io_buf, &pos, cap, " ms\r\n");
    (void)write_text_dual("MODS\\AF\\COMPARE.TXT", s_io_buf, pos);
}

static int flush_current_bench(void) {
    if (s_bm.frames < 10u) return -1;
    uint8_t fp = probe_dram_fp();
    uint8_t is_ours = (fp == 2u) ? 1u : 0u;
    S5AfSnap *sn = is_ours ? &s_snap_ours : &s_snap_stock;
    const char *tag = is_ours ? "OURS_ULTIMATE" : "STOCK_BASELINE";
    const char *rel = is_ours ? "MODS\\AF\\BENCH_US.CSV" : "MODS\\AF\\BENCH_ST.CSV";
    capture_snap(sn, fp);

    uint32_t pos = 0u, cap = (uint32_t)sizeof(s_io_buf);
    s_io_buf[0] = '\0';
    s5_str_append(s_io_buf, &pos, cap,
        "profile,dram_anchor,stab_on,frames,det_pct,eye_pct,conf_pct,center_jitter_px,roi_breath_px,dropouts,coast_rescues,dfd_reversals,lock_avg_ms,lock_min_ms,dsp_avg_ms,fps\r\n");
    s5_str_append(s_io_buf, &pos, cap, tag);                      s5_str_append(s_io_buf, &pos, cap, ",");
    s5_str_append(s_io_buf, &pos, cap, fp_name(sn->dram_fp));     s5_str_append(s_io_buf, &pos, cap, ",0,");
    s5_str_append_u32(s_io_buf, &pos, cap, sn->frames);           s5_str_append(s_io_buf, &pos, cap, ",");
    s5_str_append_u32(s_io_buf, &pos, cap, sn->det_pct);          s5_str_append(s_io_buf, &pos, cap, ",");
    s5_str_append_u32(s_io_buf, &pos, cap, sn->eye_pct);          s5_str_append(s_io_buf, &pos, cap, ",");
    s5_str_append_u32(s_io_buf, &pos, cap, sn->conf_pct);         s5_str_append(s_io_buf, &pos, cap, ",");
    append_x10(s_io_buf, &pos, cap, sn->jit_x10);                 s5_str_append(s_io_buf, &pos, cap, ",");
    append_x10(s_io_buf, &pos, cap, sn->breath_x10);              s5_str_append(s_io_buf, &pos, cap, ",");
    s5_str_append_u32(s_io_buf, &pos, cap, sn->dropouts);         s5_str_append(s_io_buf, &pos, cap, ",0,");
    s5_str_append_u32(s_io_buf, &pos, cap, sn->reversals);        s5_str_append(s_io_buf, &pos, cap, ",");
    s5_str_append_u32(s_io_buf, &pos, cap, sn->lock_avg_ms);      s5_str_append(s_io_buf, &pos, cap, ",");
    s5_str_append_u32(s_io_buf, &pos, cap, sn->lock_min_ms);      s5_str_append(s_io_buf, &pos, cap, ",");
    s5_str_append_u32(s_io_buf, &pos, cap, sn->dsp_avg_ms);       s5_str_append(s_io_buf, &pos, cap, ",");
    s5_str_append_u32(s_io_buf, &pos, cap, sn->fps);              s5_str_append(s_io_buf, &pos, cap, "\r\n");

    int rc = write_text_dual(rel, s_io_buf, pos);
    if (rc == 0) write_compare_txt();
    return rc;
}

/* ============================================================================
 * Read-Only CEVA-XM4 Telemetry Hook (0x067D1830 — Zero Buffer Mutation!)
 * ============================================================================ */

static void update_motor(uint32_t now_ms) {
    uint32_t dist_mm = s5_mmio_rd32(VA_FOCUS_DIST_MM);
    if (s_bm.frames <= 1u) {
        s_bm.prev_focus_mm = dist_mm;
        s_bm.af_active = 0u; s_bm.af_locked = 1u; s_bm.focus_dir = 0;
        return;
    }
    int32_t delta = (int32_t)dist_mm - (int32_t)s_bm.prev_focus_mm;
    if (delta >= 3 || delta <= -3) {
        int8_t dir = (delta > 0) ? 1 : -1;
        if (!s_bm.af_active) {
            s_bm.af_active = 1u; s_bm.af_locked = 0u; s_bm.af_stable_cnt = 0u;
            s_bm.af_start_ms = now_ms; s_bm.focus_dir = dir;
        } else {
            if (s_bm.focus_dir != 0 && dir != s_bm.focus_dir) s_bm.focus_reversals++;
            s_bm.focus_dir = dir; s_bm.af_stable_cnt = 0u;
        }
        s_bm.prev_focus_mm = dist_mm;
    } else if (s_bm.af_active && !s_bm.af_locked) {
        s_bm.af_stable_cnt++;
        if (s_bm.af_stable_cnt >= 3u) {
            s_bm.af_locked = 1u; s_bm.af_active = 0u; s_bm.focus_dir = 0;
            uint32_t dt = now_ms - s_bm.af_start_ms;
            if (dt > 0u && dt < 10000u) {
                s_bm.lock_ms_last = dt;
                s_bm.lock_ms_sum += dt;
                if (s_bm.lock_count == 0u || dt < s_bm.lock_ms_min) s_bm.lock_ms_min = dt;
                s_bm.lock_count++;
            }
        }
    }
}

static int hook_ceva_infer(void *req, void *ceva_raw, void *cb) {
    uint32_t t0 = s5_mmio_rd32(VA_RTOS_SYSTIM_MS);
    int rc = s_next_ceva ? s_next_ceva(req, ceva_raw, cb) : -1;
    uint32_t t1 = s5_mmio_rd32(VA_RTOS_SYSTIM_MS);
    if (s_deinited || !ceva_raw) return rc;

    s_bm.frames++;
    if (t1 >= t0 && (t1 - t0) < 2000u) s_bm.dsp_ms_sum += (t1 - t0);
    update_motor(t1);

    /* Same-class nearest-neighbor tracking for true jitter (zero Eye<->Body artifact) */
    const S5CevaRawDet *raw = (const S5CevaRawDet *)((const uint8_t *)ceva_raw + 0x10u);
    uint8_t has_eye = 0u;
    int32_t best_i = -1, same_i = -1;
    uint32_t best_sq = 0u;
    int32_t best_dist = 0x7FFFFFFF;

    for (uint32_t i = 0u; i < S5_AF_MAX_DETS; ++i) {
        uint32_t c = raw[i].cls;
        if (c < 1u || c > 6u) continue;
        uint32_t w = raw[i].w & 0xFFFFu, h = raw[i].h & 0xFFFFu;
        uint32_t sq = raw[i].score_q16 & 0xFFFFu;
        if (w == 0u || h == 0u || sq < MIN_SCORE_Q16) continue;
        if (c == 2u) has_eye = 1u;
        if (sq > best_sq) { best_sq = sq; best_i = (int32_t)i; }
        if (s_bm.prev_valid && c == s_bm.prev_cls) {
            int32_t cx = (int32_t)(raw[i].x & 0xFFFFu) + (int32_t)(w >> 1);
            int32_t cy = (int32_t)(raw[i].y & 0xFFFFu) + (int32_t)(h >> 1);
            int32_t dx = cx - s_bm.prev_cx; if (dx < 0) dx = -dx;
            int32_t dy = cy - s_bm.prev_cy; if (dy < 0) dy = -dy;
            if (dx + dy < best_dist) { best_dist = dx + dy; same_i = (int32_t)i; }
        }
    }

    int32_t pick = (same_i >= 0 && best_dist < 60) ? same_i : best_i;
    if (pick >= 0) {
        s_bm.det_frames++;
        if (has_eye) s_bm.eye_frames++;
        uint32_t w = raw[pick].w & 0xFFFFu, h = raw[pick].h & 0xFFFFu;
        int32_t cx = (int32_t)(raw[pick].x & 0xFFFFu) + (int32_t)(w >> 1);
        int32_t cy = (int32_t)(raw[pick].y & 0xFFFFu) + (int32_t)(h >> 1);
        s_bm.conf_sum += ((raw[pick].score_q16 & 0xFFFFu) * 100u) / 65535u;
        if (s_bm.prev_valid && raw[pick].cls == s_bm.prev_cls) {
            int32_t dx = cx - s_bm.prev_cx; if (dx < 0) dx = -dx;
            int32_t dy = cy - s_bm.prev_cy; if (dy < 0) dy = -dy;
            int32_t dw = (int32_t)w - s_bm.prev_w; if (dw < 0) dw = -dw;
            int32_t dh = (int32_t)h - s_bm.prev_h; if (dh < 0) dh = -dh;
            if (dx + dy < 60) {
                s_bm.jitter_sum_x10 += (uint32_t)(dx + dy) * 10u;
                s_bm.breath_sum_x10 += (uint32_t)(dw + dh) * 10u;
                s_bm.jitter_cnt++;
            }
        }
        s_bm.prev_valid = 1u;
        s_bm.prev_cls = (uint8_t)raw[pick].cls;
        s_bm.prev_cx = cx; s_bm.prev_cy = cy; s_bm.prev_w = (int32_t)w; s_bm.prev_h = (int32_t)h;
    } else {
        if (s_bm.prev_valid) s_bm.dropouts++;
        s_bm.prev_valid = 0u;
    }

    /* Periodic auto-log (every ~150 frames) */
    if (s_auto_log && (s_bm.frames - s_bm.last_auto_flush_frame) >= AUTO_LOG_INTERVAL_FRAMES) {
        s_bm.last_auto_flush_frame = s_bm.frames;
        (void)flush_current_bench();
    }
    return rc;
}

/* ============================================================================
 * Lifecycle, KV & Minimalist UI ("AF增强")
 * ============================================================================ */

static void afbs_restore_all(void) {
    s_deinited = 1u;
    if (s_auto_log && s_bm.frames >= 10u) (void)flush_current_bench();
    if (!s_api) return;
    if (s_hk_multi != S5_HOOK_INVALID_ID) { (void)s_api->hook_remove(s_hk_multi); s_hk_multi = S5_HOOK_INVALID_ID; }
    if (s_hk_sng != S5_HOOK_INVALID_ID)   { (void)s_api->hook_remove(s_hk_sng);   s_hk_sng   = S5_HOOK_INVALID_ID; }
    if (s_hk_ceva != S5_HOOK_INVALID_ID)  { (void)s_api->hook_remove(s_hk_ceva);  s_hk_ceva  = S5_HOOK_INVALID_ID; }
}
static void hook_power_off(void) {
    power_off_fn next_fn = s_next_power_off;
    afbs_restore_all();
    if (next_fn) next_fn();
}
static void afbs_deinit(void) {
    afbs_restore_all();
    if (s_api && s_hk_power_off != S5_HOOK_INVALID_ID) {
        (void)s_api->hook_remove(s_hk_power_off);
        s_hk_power_off = S5_HOOK_INVALID_ID;
    }
}

static void save_kv(void) {
    if (!s_api || s_kv == S5_KV_INVALID_HANDLE) return;
    (void)s_api->kv_set_i32(s_kv, "mdl_en", s_model_enable);
    (void)s_api->kv_set_i32(s_kv, "autolog", s_auto_log);
    if (s_api->ui_mark_cfg_dirty) s_api->ui_mark_cfg_dirty();
}

static int32_t ui_get_i32(void *ctx) { return *(int32_t *)ctx; }
static void ui_set_toggle(void *ctx, int32_t v) {
    *(int32_t *)ctx = v ? 1 : 0;
    save_kv();
    if (s_api && s_api->ui_is_open && s_api->ui_is_open()) s_api->ui_invalidate();
}

static void ui_act_use_enhanced(void *ctx) {
    (void)ctx;
    if (s_auto_log && s_bm.frames >= 10u) (void)flush_current_bench();
    volatile uint32_t *st = (volatile uint32_t *)(uintptr_t)VA_AI_MODEL_STATE;
    uint32_t ok = 0u;
    if (valid_dram_ptr(st[3]) &&
        (stream_cdnn_from_path("A:\\MODS\\AF\\HM_D_NW.BIN", (void *)(uintptr_t)st[3], CDNN_MODEL_BYTES, 6u) == 0 ||
         stream_cdnn_from_path("B:\\MODS\\AF\\HM_D_NW.BIN", (void *)(uintptr_t)st[3], CDNN_MODEL_BYTES, 6u) == 0)) ok++;
    if (valid_dram_ptr(st[4]) &&
        (stream_cdnn_from_path("A:\\MODS\\AF\\HM_SNG.BIN", (void *)(uintptr_t)st[4], CDNN_MODEL_BYTES, 2u) == 0 ||
         stream_cdnn_from_path("B:\\MODS\\AF\\HM_SNG.BIN", (void *)(uintptr_t)st[4], CDNN_MODEL_BYTES, 2u) == 0)) ok++;
    if (ok) {
        s_model_enable = 1; save_kv();
        s5_memzero(&s_bm, (uint32_t)sizeof(s_bm));
        s_api->ui_invalidate();
        s_api->ui_toast("增强模型已加载! 按回放再拍摄生效", 2000u);
    } else {
        s_api->ui_toast("请先在拍摄界面开启主体识别", 1600u);
    }
}

static void ui_act_use_stock(void *ctx) {
    (void)ctx;
    if (s_auto_log && s_bm.frames >= 10u) (void)flush_current_bench();
    nand_load_fn loader = s_next_multi ? s_next_multi : (nand_load_fn)(uintptr_t)(VA_NAND_LOAD_FUNC | 1u);
    volatile uint32_t *st = (volatile uint32_t *)(uintptr_t)VA_AI_MODEL_STATE;
    uint32_t ok = 0u;
    if (valid_dram_ptr(st[3]) && loader(ROM_HM_D_NW, (void *)(uintptr_t)st[3], CDNN_MODEL_BYTES) == 0) ok++;
    if (valid_dram_ptr(st[4]) && loader(ROM_HM_D_NW_SNG, (void *)(uintptr_t)st[4], CDNN_MODEL_BYTES) == 0) ok++;
    if (ok) {
        s_model_enable = 0; save_kv();
        s5_memzero(&s_bm, (uint32_t)sizeof(s_bm));
        s_api->ui_invalidate();
        s_api->ui_toast("已切回100%原厂模型! 按回放再拍摄生效", 2000u);
    } else {
        s_api->ui_toast("请先在拍摄界面开启主体识别", 1600u);
    }
}

static void ui_act_save_now(void *ctx) {
    (void)ctx;
    int rc = flush_current_bench();
    if (s_api) s_api->ui_toast(rc == 0 ? "已保存数据文件 (BENCH_ST/US)" : "采样帧数不足", 1600u);
}

static void ui_fmt_status(void *ctx, char *buf, uint32_t cap) {
    (void)ctx;
    uint32_t pos = 0u;
    buf[0] = '\0';
    uint8_t fp = probe_dram_fp();
    s5_str_append(buf, &pos, cap, fp == 2u ? "增强模型(V4)" : (fp == 1u ? "原厂模型(V2.9)" : "未开启主体识别"));
}

static void ui_fmt_live(void *ctx, char *buf, uint32_t cap) {
    (void)ctx;
    uint32_t pos = 0u;
    buf[0] = '\0';
    uint32_t f = s_bm.frames ? s_bm.frames : 1u;
    uint32_t lock_avg = s_bm.lock_count ? (s_bm.lock_ms_sum / s_bm.lock_count) : 0u;
    s5_str_append(buf, &pos, cap, "检:"); s5_str_append_u32(buf, &pos, cap, (s_bm.det_frames * 100u) / f);
    s5_str_append(buf, &pos, cap, "% 眼:"); s5_str_append_u32(buf, &pos, cap, (s_bm.eye_frames * 100u) / f);
    s5_str_append(buf, &pos, cap, "% 锁:"); s5_str_append_u32(buf, &pos, cap, lock_avg);
    s5_str_append(buf, &pos, cap, "ms");
}

__attribute__((section(".text.s5_plugin_init")))
int s5_plugin_init(const S5CoreApi *api) {
    if (!api || api->abi_major != S5_PLUGIN_ABI_MAJOR) return -1;
    s_api = api;
    s_deinited = 0u;
    s_has_stream_api = (api->struct_size >= (uint32_t)(offsetof(S5CoreApi, file_close) + sizeof(api->file_close)) &&
                        api->file_open && api->file_read && api->file_close) ? 1u : 0u;
    s5_memzero(&s_bm, (uint32_t)sizeof(s_bm));
    s5_memzero(&s_snap_stock, (uint32_t)sizeof(s_snap_stock));
    s5_memzero(&s_snap_ours, (uint32_t)sizeof(s_snap_ours));

    if (api->kv_open_self) {
        s_kv = api->kv_open_self();
        if (s_kv != S5_KV_INVALID_HANDLE) {
            int32_t v = 0;
            if (api->kv_get_i32(s_kv, "mdl_en", &v) == 0) s_model_enable = v ? 1 : 0;
            if (api->kv_get_i32(s_kv, "autolog", &v) == 0) s_auto_log = v ? 1 : 0;
        }
    }
    if (api->register_deinit) (void)api->register_deinit(afbs_deinit);

    if (s_has_stream_api &&
        rd_code32_safe(VA_HM_D_NW_CALLSITE) == 0xF91CF029u &&
        rd_code32_safe(VA_HM_D_NW_SNG_CALLSITE) == 0xF906F029u) {
        (void)api->hook_bl(VA_HM_D_NW_CALLSITE, (void *)hook_load_hm_d_nw, &s_hk_multi, (void **)&s_next_multi);
        (void)api->hook_bl(VA_HM_D_NW_SNG_CALLSITE, (void *)hook_load_hm_d_nw_sng, &s_hk_sng, (void **)&s_next_sng);
    }
    if (s5_mmio_rd16(VA_CEVA_INFER_FUNC) == CEVA_INFER_HW0_STOCK &&
        s5_mmio_rd16(VA_CEVA_INFER_FUNC + 2u) == CEVA_INFER_HW1_STOCK) {
        (void)api->hook_inline(VA_CEVA_INFER_FUNC, (void *)hook_ceva_infer, &s_hk_ceva, (void **)&s_next_ceva);
    }
    (void)api->hook_inline(VA_POWER_OFF_DRAM_SLEEP, (void *)hook_power_off, &s_hk_power_off, (void **)&s_next_power_off);

    S5UiHandle tab = api->ui_add_l1_tab("AF增强", FOURCC_AFBS);
    if (tab >= 0) {
        static const S5UiItemSpec items[6] = {
            { .plugin_fourcc = FOURCC_AFBS, .item_id = 1u, .kind = S5_UI_INFO,   .flags = S5_UI_FLAG_LIVE, .refresh_ms = 300u, .label = "当前对焦模型",       .format_val = ui_fmt_status },
            { .plugin_fourcc = FOURCC_AFBS, .item_id = 2u, .kind = S5_UI_ACTION, .label = "切换为[增强对焦模型]", .on_action = ui_act_use_enhanced },
            { .plugin_fourcc = FOURCC_AFBS, .item_id = 3u, .kind = S5_UI_ACTION, .label = "切换为[原厂对焦模型]", .on_action = ui_act_use_stock },
            { .plugin_fourcc = FOURCC_AFBS, .item_id = 4u, .kind = S5_UI_TOGGLE, .flags = S5_UI_FLAG_PERSIST | S5_UI_FLAG_HIGHLIGHT_ON, .label = "自动记录量化数据", .ctx = &s_auto_log, .get_val = ui_get_i32, .set_val = ui_set_toggle },
            { .plugin_fourcc = FOURCC_AFBS, .item_id = 5u, .kind = S5_UI_INFO,   .flags = S5_UI_FLAG_LIVE, .refresh_ms = 300u, .label = "实时量化",           .format_val = ui_fmt_live },
            { .plugin_fourcc = FOURCC_AFBS, .item_id = 6u, .kind = S5_UI_ACTION, .label = "立即保存数据文件",     .on_action = ui_act_save_now },
        };
        for (uint32_t i = 0u; i < 6u; ++i) (void)api->ui_register_item(tab, &items[i]);
    }
    return 0;
}
