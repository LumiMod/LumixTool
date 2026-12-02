import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import dcS5Front from './assets/camera/dc-s5-front.webp';
import dcS5Back from './assets/camera/dc-s5-back.webp';

export const CAMERA_MODEL_STORAGE_KEY = 'lumixtool.cameraModel';
export const DEFAULT_CAMERA_MODEL_ID = 'dc-s5';

export const CAMERA_MODELS = [
  {
    id: 'dc-s5',
    brand: 'LUMIX',
    code: 'DC-S5',
    displayName: 'LUMIX DC-S5',
    shortName: 'DC-S5',
    firmware: '2.9',
    descKey: 'model.dcS5Desc',
    supported: true,
    frontImage: dcS5Front,
    backImage: dcS5Back,
    desktopTools: ['lut-direct', 'focus-sound', 'memory', 'open-gate', 'firmware-update'],
    mobileTools: ['lut', 'formats', 'audio', 'firmware', 'memory'],
  },
];

const SUPPORTED_MODELS = new Map(
  CAMERA_MODELS.filter(item => item.supported).map(item => [item.id, item]),
);

export function getCameraModel(id) {
  return SUPPORTED_MODELS.get(id) || CAMERA_MODELS[0];
}

export function getStoredCameraModelId() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const saved = localStorage.getItem(CAMERA_MODEL_STORAGE_KEY);
    return saved && SUPPORTED_MODELS.has(saved) ? saved : null;
  } catch {
    return null;
  }
}

export function saveCameraModelId(id) {
  if (!SUPPORTED_MODELS.has(id)) return;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(CAMERA_MODEL_STORAGE_KEY, id);
    }
  } catch {}
}

const CameraModelContext = createContext({
  modelId: DEFAULT_CAMERA_MODEL_ID,
  model: CAMERA_MODELS[0],
  models: CAMERA_MODELS,
  setModelId: () => {},
});

export function CameraModelProvider({ children, initialModelId = null }) {
  const resolvedInitial = initialModelId && SUPPORTED_MODELS.has(initialModelId)
    ? initialModelId
    : getStoredCameraModelId() || DEFAULT_CAMERA_MODEL_ID;
  const [modelId, setModelIdState] = useState(resolvedInitial);

  const setModelId = useCallback(nextId => {
    if (!SUPPORTED_MODELS.has(nextId)) return;
    setModelIdState(nextId);
    saveCameraModelId(nextId);
  }, []);

  const value = useMemo(() => ({
    modelId,
    model: getCameraModel(modelId),
    models: CAMERA_MODELS,
    setModelId,
  }), [modelId, setModelId]);

  return <CameraModelContext.Provider value={value}>{children}</CameraModelContext.Provider>;
}

export function useCameraModel() {
  return useContext(CameraModelContext);
}
