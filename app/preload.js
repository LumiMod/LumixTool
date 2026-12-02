const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  env: () => ipcRenderer.invoke('env'),
  pickPython: () => ipcRenderer.invoke('pick-python'),
  pickAudio: () => ipcRenderer.invoke('pick-audio'),
  pickFirmware: () => ipcRenderer.invoke('pick-firmware'),
  verifyFirmware: (filePath, options) => ipcRenderer.invoke('verify-firmware', filePath, options),
  status: () => ipcRenderer.invoke('status'),
  driverStatus: () => ipcRenderer.invoke('driver-status'),
  installDriver: () => ipcRenderer.invoke('driver-install'),
  uninstallDriver: options => ipcRenderer.invoke('driver-uninstall', options),
  openZadig: () => ipcRenderer.invoke('open-external', 'https://zadig.akeo.ie/'),
  openGithub: () => ipcRenderer.invoke('open-external', 'https://github.com/USER-HFC/Lumix_Tool'),
  readFile: path => ipcRenderer.invoke('read-file', path),
  pathForFile: file => webUtils.getPathForFile(file),
  apply: (pcm, samples) => ipcRenderer.invoke('apply', { pcm, samples }),
  restore: () => ipcRenderer.invoke('restore'),
  dump: () => ipcRenderer.invoke('dump'),
  scanMemory: () => ipcRenderer.invoke('scan-memory'),
  pickDumpMemoryPath: options => ipcRenderer.invoke('pick-dump-memory-path', options),
  pickCalibrationDir: () => ipcRenderer.invoke('pick-calibration-dir'),
  dumpMemory: options => ipcRenderer.invoke('dump-memory', options),
  dumpCalibration: options => (options === undefined ? ipcRenderer.invoke('dump-calibration') : ipcRenderer.invoke('dump-calibration', options)),
  setUnlock: payload => ipcRenderer.invoke(
    'set-unlock',
    payload && typeof payload === 'object'
      ? { enable: payload.enable === true, cinema: payload.cinema === true }
      : payload === true,
  ),
  stageFlashUnlock: options => ipcRenderer.invoke('flash-stage', options),
  verifyFlashUnlock: options => ipcRenderer.invoke('flash-verify', options),
  cancelFlashUnlock: () => ipcRenderer.invoke('flash-cancel'),
  setUpdateBypass: enable => ipcRenderer.invoke('set-update-bypass', enable === true),
  setLut: options => ipcRenderer.invoke('set-lut', options),
  uploadLutSlot: options => ipcRenderer.invoke('upload-lut-slot', options),
  saveVlt: (filename, content) => ipcRenderer.invoke('save-vlt', { filename, content }),
  memoryMap: version => ipcRenderer.invoke('memory-map', version),
  exportMemory: version => ipcRenderer.invoke('export-memory', version),
  applySlot: (index, pcm, samples, version) => ipcRenderer.invoke('apply-slot', { index, pcm, samples, version }),
  applySlots: (indices, pcm, samples, version) => ipcRenderer.invoke('apply-slots', { indices, pcm, samples, version }),
  restoreId: (index, version) => ipcRenderer.invoke('restore-id', { index, version }),
  restoreAll: version => ipcRenderer.invoke('restore-all', { version }),
  renameSound: (version, index, label) => ipcRenderer.invoke('rename-sound', { version, index, label }),
  configureMock: options => ipcRenderer.invoke('mock-configure', options),
  afBoostAssets: () => ipcRenderer.invoke('af-boost-assets'),
  afBoostPickSd: () => ipcRenderer.invoke('af-boost-pick-sd'),
  afBoostPickFile: kind => ipcRenderer.invoke('af-boost-pick-file', kind),
  afBoostDeploySd: options => ipcRenderer.invoke('af-boost-deploy-sd', options),
  afBoostRemoveSd: sdRoot => ipcRenderer.invoke('af-boost-remove-sd', sdRoot),
  afBoostReadBench: sdRoot => ipcRenderer.invoke('af-boost-read-bench', sdRoot),
  afBoostExportFeedback: options => ipcRenderer.invoke('af-boost-export-feedback', options),
  onProgress: callback => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('progress', listener);
    return () => ipcRenderer.removeListener('progress', listener);
  },
});
