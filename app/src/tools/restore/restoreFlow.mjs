import firmware from '../../official-restore.json' with { type: 'json' };

export const restoreErrors = [
  'RESTORE_NETWORK', 'RESTORE_LICENSE', 'RESTORE_SOURCE', 'RESTORE_CACHE',
  'RESTORE_TARGET', 'RESTORE_VERIFY', 'RESTORE_BUSY', 'RESTORE_MODEL',
];

export const restoreFileNames = { bin: firmware.fileName, upd: firmware.recoveryName };

export function startRestoreRequest(state, action, modelId, bridge) {
  if (modelId !== firmware.modelId) return null;
  let pending;
  let invoke;
  if (state.phase === 'idle' && action === 'get') {
    pending = { phase: 'checking' };
    invoke = () => bridge.onGetOfficialRestore({ modelId });
  } else if (state.phase === 'license' && state.licenseText?.trim() && state.licenseId?.trim() && action === 'accept') {
    pending = { phase: 'fetching' };
    invoke = () => bridge.onFetchOfficialRestore({ modelId, licenseId: state.licenseId, accepted: true });
  } else if (state.phase === 'ready' && (action === 'bin' || action === 'upd')) {
    pending = { phase: 'saving', kind: action };
    invoke = () => bridge.onSaveOfficialRestore({ modelId, kind: action });
  } else {
    return null;
  }

  const saving = pending.phase === 'saving';
  function failed(code) {
    const error = restoreErrors.includes(code) ? code : 'UNKNOWN';
    const retrySave = saving && (error === 'RESTORE_TARGET' || error === 'RESTORE_BUSY');
    return { phase: retrySave ? 'ready' : 'idle', error };
  }

  return {
    pending,
    async run() {
      let result;
      try {
        result = await invoke();
      } catch (error) {
        return failed(error?.code);
      }
      if (result?.canceled === true || result?.cancelled === true) return { phase: saving ? 'ready' : 'idle' };
      if (result?.ok !== true) return failed(result?.code);
      if (saving) {
        const verified = result.verified === true && result.name === restoreFileNames[action]
          && result.bytes === firmware.fileBytes && typeof result.sha256 === 'string'
          && result.sha256.toLowerCase() === firmware.fileSha256.toLowerCase();
        return verified ? { phase: 'saved', kind: action } : failed('RESTORE_VERIFY');
      }
      if (result.cached === true) return { phase: 'ready' };
      if (pending.phase === 'fetching') return failed('RESTORE_CACHE');
      if (result.cached === false && typeof result.licenseText === 'string' && result.licenseText.trim()
        && typeof result.licenseId === 'string' && result.licenseId.trim()) {
        return { phase: 'license', licenseText: result.licenseText, licenseId: result.licenseId };
      }
      return failed('RESTORE_LICENSE');
    },
  };
}
