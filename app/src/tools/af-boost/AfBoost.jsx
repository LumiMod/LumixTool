import { useEffect, useState } from 'react';
import {
  AimOutlined,
  CheckCircleFilled,
  DeleteOutlined,
  FolderOpenOutlined,
  RocketOutlined,
  SafetyCertificateOutlined,
  UploadOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import './AfBoost.css';

function shortHash(hash) {
  if (!hash || hash.length < 16) return hash || '-';
  return `${hash.slice(0, 10)}…${hash.slice(-6)}`;
}

export default function AfBoost() {
  const [sdRoot, setSdRoot] = useState('');
  const [plugin, setPlugin] = useState(null);
  const [multi, setMulti] = useState(null);
  const [portrait, setPortrait] = useState(null);
  const [enableList, setEnableList] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [bench, setBench] = useState(null);
  const [fbLens, setFbLens] = useState('');
  const [fbScene, setFbScene] = useState('');
  const [fbIssue, setFbIssue] = useState('综合体验');
  const [fbRating, setFbRating] = useState(5);
  const [fbNotes, setFbNotes] = useState('');
  const [fbReport, setFbReport] = useState(null);

  useEffect(() => {
    let active = true;
    window.api?.afBoostAssets?.().then(res => {
      if (!active || !res?.ok) return;
      if (res.plugin?.ok) setPlugin(res.plugin);
      if (res.multi?.ok) setMulti(res.multi);
      if (res.portrait?.ok) setPortrait(res.portrait);
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  async function pickSd() {
    const res = await window.api?.afBoostPickSd?.();
    if (res?.ok && !res.canceled && res.dir) {
      setSdRoot(res.dir);
      setResult(null);
      const b = await window.api?.afBoostReadBench?.(res.dir).catch(() => null);
      if (b?.ok) setBench(b);
    }
  }

  async function refreshBench() {
    if (!sdRoot) return;
    const b = await window.api?.afBoostReadBench?.(sdRoot).catch(() => null);
    if (b?.ok) setBench(b);
  }

  async function exportFeedback() {
    if (!sdRoot) return;
    const res = await window.api?.afBoostExportFeedback?.({
      sdRoot,
      lens: fbLens,
      scene: fbScene,
      issueType: fbIssue,
      rating: Number(fbRating) || 5,
      notes: fbNotes,
    }).catch(err => ({ ok: false, error: err?.message || String(err) }));
    if (res?.ok) {
      setFbReport(res);
      try { await navigator.clipboard?.writeText?.(res.markdown); } catch {}
    } else if (res) {
      setResult({ ok: false, error: res.error || '生成反馈报告失败。' });
    }
  }

  async function pickFile(kind) {
    const res = await window.api?.afBoostPickFile?.(kind);
    if (!res || res.canceled) return;
    if (!res.ok) {
      setResult({ ok: false, error: res.error || '文件校验失败。' });
      return;
    }
    if (kind === 'plugin') setPlugin(res);
    else if (kind === 'multi') setMulti(res);
    else if (kind === 'portrait') setPortrait(res);
    setResult(null);
  }

  async function deploy() {
    if (busy) return;
    setBusy(true);
    setResult(null);
    try {
      const res = await window.api?.afBoostDeploySd?.({
        sdRoot,
        pluginPath: plugin?.path,
        multiModelPath: multi?.path || null,
        sngModelPath: portrait?.path || null,
        enableInListTxt: enableList,
      });
      setResult(res || { ok: false, error: '部署接口不可用。' });
    } catch (err) {
      setResult({ ok: false, error: err?.message || String(err) });
    } finally {
      setBusy(false);
    }
  }

  async function removeFromSd() {
    if (busy || !sdRoot) return;
    setBusy(true);
    setResult(null);
    try {
      const res = await window.api?.afBoostRemoveSd?.(sdRoot);
      setResult(res?.ok ? { ok: true, removed: res.removed } : (res || { ok: false, error: '卸载失败。' }));
    } catch (err) {
      setResult({ ok: false, error: err?.message || String(err) });
    } finally {
      setBusy(false);
    }
  }

  const canDeploy = Boolean(sdRoot && plugin?.ok && (multi?.ok || portrait?.ok) && !busy);

  return (
    <div className="af-boost">
      <header className="af-boost__hero">
        <div className="af-boost__title">
          <AimOutlined />
          <div>
            <h2>对焦识别增强（流式 SD 插件版）</h2>
            <p>
              零刷机、零 NAND 写入。通过 Luminol 流式文件接口在机身加载 4 MiB CDNN 对焦模型，
              并叠加 DFD 稳框防拉风箱（遮挡保持 + 自适应平滑）。
            </p>
          </div>
        </div>
        <div className="af-boost__badges">
          <span><SafetyCertificateOutlined /> 0 B NAND 写入</span>
          <span>DC-S5 V2.9 · Luminol ABI v2</span>
        </div>
      </header>

      <section className="af-boost__card">
        <div className="af-boost__row">
          <div>
            <h3>1. 目标 SD 卡根目录</h3>
            <p className="af-boost__hint">
              将写入 <code>MODS\AF_BOOST.S5P</code>、<code>MODS\AF\HM_D_NW.BIN</code>、<code>MODS\AF\HM_SNG.BIN</code> 并自动更新 <code>MODS\LIST.TXT</code>。
            </p>
          </div>
          <button type="button" className="af-boost__btn" onClick={pickSd} disabled={busy}>
            <FolderOpenOutlined /> 选择 SD 卡
          </button>
        </div>
        <div className="af-boost__path">{sdRoot || '尚未选择 SD 卡根目录（例如 G:\\）'}</div>
      </section>

      <section className="af-boost__grid">
        <div className="af-boost__card">
          <div className="af-boost__row">
            <h3>2. 流式插件 (AF_BOOST.S5P)</h3>
            <button type="button" className="af-boost__btn" onClick={() => pickFile('plugin')} disabled={busy}>
              <UploadOutlined /> 选择 .s5p
            </button>
          </div>
          {plugin?.ok ? (
            <ul className="af-boost__meta">
              <li><strong>文件：</strong>{plugin.name} ({plugin.size} B)</li>
              <li><strong>ABI / CRC32：</strong>v{plugin.abiMajor} · {plugin.crc32}</li>
              <li><strong>SHA-256：</strong><code>{shortHash(plugin.sha256)}</code></li>
            </ul>
          ) : (
            <p className="af-boost__hint">未检测到内置 AF_BOOST.S5P，请手动选择已编译的 .s5p 插件。</p>
          )}
        </div>

        <div className="af-boost__card">
          <div className="af-boost__row">
            <h3>3. 六类全能模型 (HM_D_NW.BIN)</h3>
            <button type="button" className="af-boost__btn" onClick={() => pickFile('multi')} disabled={busy}>
              <UploadOutlined /> 选择 6 类 .bin
            </button>
          </div>
          {multi?.ok ? (
            <ul className="af-boost__meta">
              <li><strong>识别：</strong>{multi.knownName}</li>
              <li><strong>锚框：</strong>{multi.anchors ? `[${multi.anchors.join(', ')}]` : '自定义'}</li>
              <li><strong>SHA-256：</strong><code>{shortHash(multi.sha256)}</code></li>
            </ul>
          ) : (
            <p className="af-boost__hint">可选：4 MiB 6 类模型（人/眼/动物/鸟）。</p>
          )}
        </div>

        <div className="af-boost__card">
          <div className="af-boost__row">
            <h3>4. 人像眼控模型 (HM_SNG.BIN)</h3>
            <button type="button" className="af-boost__btn" onClick={() => pickFile('portrait')} disabled={busy}>
              <UploadOutlined /> 选择 2 类 .bin
            </button>
          </div>
          {portrait?.ok ? (
            <ul className="af-boost__meta">
              <li><strong>识别：</strong>{portrait.knownName}</li>
              <li><strong>锚框：</strong>{portrait.anchors ? `[${portrait.anchors.join(', ')}]` : '自定义'}</li>
              <li><strong>SHA-256：</strong><code>{shortHash(portrait.sha256)}</code></li>
            </ul>
          ) : (
            <p className="af-boost__hint">可选：4 MiB 2 类人像/眼控专用模型。</p>
          )}
        </div>
      </section>

      <section className="af-boost__actions">
        <label className="af-boost__check">
          <input type="checkbox" checked={enableList} onChange={e => setEnableList(e.target.checked)} />
          自动将 <code>AF_BOOST.S5P</code> 加入 <code>MODS\LIST.TXT</code>（保留已有插件）
        </label>
        <div className="af-boost__btn-group">
          <button type="button" className="af-boost__btn af-boost__btn--primary" onClick={deploy} disabled={!canDeploy}>
            <RocketOutlined /> {busy ? '正在写入并校验…' : '一键部署到 SD 卡'}
          </button>
          <button type="button" className="af-boost__btn af-boost__btn--danger" onClick={removeFromSd} disabled={!sdRoot || busy}>
            <DeleteOutlined /> 从 SD 卡卸载
          </button>
          <button type="button" className="af-boost__btn" onClick={refreshBench} disabled={!sdRoot || busy}>
            读取实机量化对比 (BENCH_ST / BENCH_US)
          </button>
        </div>
      </section>

      {bench && (bench.stock || bench.ours) && (
        <section className="af-boost__card">
          <h3>5. 实机双文件量化对比（原厂 BENCH_ST.CSV vs 终极版 BENCH_US.CSV）</h3>
          {bench.compareText ? (
            <pre className="af-boost__path">{bench.compareText}</pre>
          ) : (
            <ul className="af-boost__meta">
              {bench.stock && <li><strong>原厂 (BENCH_ST.CSV)：</strong>检出 {bench.stock.det_pct}% · 眼控 {bench.stock.eye_pct}% · 抖动 {bench.stock.center_jitter_px}px · 拉风箱 {bench.stock.dfd_reversals} · 均锁 {bench.stock.lock_avg_ms}ms</li>}
              {bench.ours && <li><strong>终极版 (BENCH_US.CSV)：</strong>检出 {bench.ours.det_pct}% · 眼控 {bench.ours.eye_pct}% · 抖动 {bench.ours.center_jitter_px}px · 拉风箱 {bench.ours.dfd_reversals} · 均锁 {bench.ours.lock_avg_ms}ms</li>}
            </ul>
          )}
        </section>
      )}

      {sdRoot && (
        <section className="af-boost__card">
          <div className="af-boost__row">
            <h3>6. 生成用户对焦反馈包（自动附带实机量化数据 + 模型指纹）</h3>
            <button type="button" className="af-boost__btn af-boost__btn--primary" onClick={exportFeedback} disabled={busy}>
              生成并复制 FEEDBACK.MD
            </button>
          </div>
          <div className="af-boost__grid">
            <input className="af-boost__path" placeholder="镜头型号（如 50mm F1.8 / 20-60）" value={fbLens} onChange={e => setFbLens(e.target.value)} />
            <input className="af-boost__path" placeholder="拍摄场景（如 暗光人像 / 动物 / 手办）" value={fbScene} onChange={e => setFbScene(e.target.value)} />
            <select className="af-boost__path" value={fbIssue} onChange={e => setFbIssue(e.target.value)}>
              <option value="综合体验">综合体验</option>
              <option value="拉风箱/呼吸">拉风箱 / 呼吸</option>
              <option value="丢眼/切脸">丢眼 / 眼脸乱跳</option>
              <option value="追焦偏慢">快速追焦偏慢</option>
              <option value="误识别背景">误识别背景</option>
            </select>
            <select className="af-boost__path" value={fbRating} onChange={e => setFbRating(e.target.value)}>
              <option value={5}>5 分 · 明显强于原厂</option>
              <option value={4}>4 分 · 优于原厂</option>
              <option value={3}>3 分 · 与原厂接近</option>
              <option value={2}>2 分 · 仍有明显问题</option>
              <option value={1}>1 分 · 不如原厂</option>
            </select>
          </div>
          <input
            className="af-boost__path"
            style={{ width: '100%', marginTop: 10 }}
            placeholder="补充描述（例如：逆光侧脸眼控偶发切回鼻尖…）"
            value={fbNotes}
            onChange={e => setFbNotes(e.target.value)}
          />
          {fbReport?.ok && (
            <p className="af-boost__hint">已保存至 <code>{fbReport.path}</code> 并自动复制到剪贴板，可直接粘贴到 GitHub Issue 或群里反馈！</p>
          )}
        </section>
      )}

      {result && (
        <div className={`af-boost__banner ${result.ok ? 'af-boost__banner--ok' : 'af-boost__banner--err'}`}>
          {result.ok ? <CheckCircleFilled /> : <WarningOutlined />}
          <div>
            {result.ok && result.written && (
              <>
                <strong>部署完成且 SHA-256 读回校验通过！</strong>
                <p>已写入 {result.written.length} 个文件到 {result.sdRoot}。插卡开机后在机身 Luminol 菜单「AF增强」即可随时开关与查看流式加载状态。</p>
              </>
            )}
            {result.ok && result.removed && (
              <>
                <strong>已从 SD 卡卸载 AF Boost。</strong>
                <p>共清理 {result.removed.length} 个文件并更新 LIST.TXT，相机将自动回退至 100% 原厂 NAND 模型。</p>
              </>
            )}
            {!result.ok && (
              <>
                <strong>操作未完成</strong>
                <p>{result.error}</p>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
