import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

interface ThemeVariant {
  dark?: boolean;
  colors?: Record<string, string>;
}

interface ThemePayload {
  mode?: string;
  light?: ThemeVariant;
  dark?: ThemeVariant;
}

type EnvPreset = "studio" | "warm" | "cool" | "dark" | "none";
type TexMode = "textured" | "clay";

interface LightingSettings {
  preset: EnvPreset;
  ambientIntensity: number;
  ambientColor: string;
  envIntensity: number;
  envRotation: number;
  keyIntensity: number;
  keyAngle: number;
  exposure: number;
}

interface DetectedTexture {
  texture: THREE.Texture;
  slot: string;
  name: string;
  width: number;
  height: number;
  thumbUrl: string | null;
}

const STORAGE_KEY = "bowerbird.glb-preview.lighting.v1";

const DEFAULT_LIGHTING: LightingSettings = {
  preset: "studio",
  ambientIntensity: 0.7,
  ambientColor: "#ffffff",
  envIntensity: 1.0,
  envRotation: 0,
  keyIntensity: 1.4,
  keyAngle: 45,
  exposure: 1.05,
};

const TEXTURE_SLOTS: ReadonlyArray<{ key: keyof THREE.MeshStandardMaterial; label: string; srgb?: boolean }> = [
  { key: "map", label: "Base Color", srgb: true },
  { key: "normalMap", label: "Normal" },
  { key: "roughnessMap", label: "Roughness" },
  { key: "metalnessMap", label: "Metalness" },
  { key: "aoMap", label: "Ambient Occlusion" },
  { key: "emissiveMap", label: "Emissive", srgb: true },
  { key: "bumpMap", label: "Bump" },
  { key: "alphaMap", label: "Alpha" },
];

const canvas = document.getElementById("stage") as HTMLCanvasElement | null;
const dropOverlay = document.getElementById("drop-overlay");
const statusEl = document.getElementById("status");
const infoEl = document.getElementById("info");

const btnGrid = document.getElementById("btn-grid");
const btnWire = document.getElementById("btn-wire");
const btnTex = document.getElementById("btn-tex");
const btnLight = document.getElementById("btn-light");
const btnReset = document.getElementById("btn-reset");

const panelLight = document.getElementById("panel-light");
const panelTex = document.getElementById("panel-tex");

const btnLightReset = document.getElementById("btn-light-reset");
const envPresetsEl = document.getElementById("env-presets");
const rangeAmbient = document.getElementById("range-ambient") as HTMLInputElement | null;
const valAmbient = document.getElementById("val-ambient");
const inputAmbientColor = document.getElementById("input-ambient-color") as HTMLInputElement | null;
const rangeEnv = document.getElementById("range-env") as HTMLInputElement | null;
const valEnv = document.getElementById("val-env");
const rangeEnvRot = document.getElementById("range-env-rot") as HTMLInputElement | null;
const valEnvRot = document.getElementById("val-env-rot");
const rangeKey = document.getElementById("range-key") as HTMLInputElement | null;
const valKey = document.getElementById("val-key");
const rangeKeyAngle = document.getElementById("range-key-angle") as HTMLInputElement | null;
const valKeyAngle = document.getElementById("val-key-angle");
const rangeExposure = document.getElementById("range-exposure") as HTMLInputElement | null;
const valExposure = document.getElementById("val-exposure");

const texModesEl = document.getElementById("tex-modes");
const valTexCount = document.getElementById("val-tex-count");
const texListEl = document.getElementById("tex-list");
const btnTexUpload = document.getElementById("btn-tex-upload");
const btnTexFlipY = document.getElementById("btn-tex-flipy");
const btnTexRestore = document.getElementById("btn-tex-restore");
const inputTexFile = document.getElementById("input-tex-file") as HTMLInputElement | null;
const texTilingEl = document.getElementById("tex-tiling");

function setStatus(text: string | null): void {
  if (!statusEl) return;
  if (!text) {
    statusEl.classList.add("hidden");
    statusEl.textContent = "";
  } else {
    statusEl.classList.remove("hidden");
    statusEl.textContent = text;
  }
}

async function applyTheme(): Promise<boolean> {
  let isDark = globalThis.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true;
  try {
    const res = await fetch("/_api/theme");
    if (res.ok) {
      const payload = (await res.json()) as ThemePayload;
      if (payload.mode === "dark") isDark = true;
      else if (payload.mode === "light") isDark = false;
      const variant = isDark ? payload.dark : payload.light;
      if (variant?.colors) {
        const root = document.documentElement;
        if (variant.colors.surface) root.style.setProperty("--surface", variant.colors.surface);
        if (variant.colors.text) root.style.setProperty("--text", variant.colors.text);
        if (variant.colors.muted) root.style.setProperty("--muted", variant.colors.muted);
        if (variant.colors.hairline) root.style.setProperty("--hairline", variant.colors.hairline);
        if (variant.colors.hover) root.style.setProperty("--hover", variant.colors.hover);
        if (variant.colors.accent) root.style.setProperty("--accent", variant.colors.accent);
        if (variant.colors.onAccent) root.style.setProperty("--on-accent", variant.colors.onAccent);
      }
    }
  } catch {
    // Keep fallback CSS theme variables when running standalone.
  }
  return isDark;
}

function loadSavedLighting(): LightingSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_LIGHTING };
    const parsed = JSON.parse(raw) as Partial<LightingSettings>;
    return {
      ...DEFAULT_LIGHTING,
      ...parsed,
    };
  } catch {
    return { ...DEFAULT_LIGHTING };
  }
}

function saveLighting(settings: LightingSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage errors in restricted webviews.
  }
}

function buildProceduralEnvScene(preset: Exclude<EnvPreset, "studio" | "none">): THREE.Scene {
  const envScene = new THREE.Scene();
  const boxGeo = new THREE.BoxGeometry(20, 20, 20);
  const panelGeo = new THREE.PlaneGeometry(8, 8);
  const disposables: Array<{ dispose: () => void }> = [boxGeo, panelGeo];

  let bgColor = 0x18181b;
  let topColor = 0xffffff;
  let topIntensity = 4;
  let leftColor = 0xffffff;
  let leftIntensity = 2.5;
  let rightColor = 0xffffff;
  let rightIntensity = 2.0;

  if (preset === "warm") {
    bgColor = 0x2a1c14;
    topColor = 0xffdca8;
    topIntensity = 4.2;
    leftColor = 0xffb36b;
    leftIntensity = 3.2;
    rightColor = 0x8fb3e8;
    rightIntensity = 1.4;
  } else if (preset === "cool") {
    bgColor = 0x16202c;
    topColor = 0xdbeafe;
    topIntensity = 4.2;
    leftColor = 0x93c5fd;
    leftIntensity = 2.6;
    rightColor = 0xfef3c7;
    rightIntensity = 1.6;
  } else if (preset === "dark") {
    bgColor = 0x050507;
    topColor = 0xe4e4e7;
    topIntensity = 1.2;
    leftColor = 0x60a5fa;
    leftIntensity = 4.5;
    rightColor = 0xf59e0b;
    rightIntensity = 3.5;
  }

  const roomMat = new THREE.MeshBasicMaterial({ color: bgColor, side: THREE.BackSide });
  disposables.push(roomMat);
  envScene.add(new THREE.Mesh(boxGeo, roomMat));

  const addPanel = (color: number, intensity: number, pos: [number, number, number], rot: [number, number, number]) => {
    const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity) });
    disposables.push(mat);
    const mesh = new THREE.Mesh(panelGeo, mat);
    mesh.position.set(...pos);
    mesh.rotation.set(...rot);
    envScene.add(mesh);
  };

  addPanel(topColor, topIntensity, [0, 9.5, 0], [Math.PI / 2, 0, 0]);
  addPanel(leftColor, leftIntensity, [-9.5, 2, 2], [0, Math.PI / 2, 0]);
  addPanel(rightColor, rightIntensity, [9.5, 1.5, -2], [0, -Math.PI / 2, 0]);

  envScene.userData._disposables = disposables;
  return envScene;
}

function disposeProceduralEnvScene(envScene: THREE.Scene): void {
  const disposables = envScene.userData._disposables as Array<{ dispose: () => void }> | undefined;
  if (!disposables) return;
  for (const item of disposables) item.dispose();
}

function makeTextureThumbnail(image: unknown): string | null {
  if (!image) return null;
  try {
    const size = 48;
    const c = document.createElement("canvas");
    c.width = size;
    c.height = size;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    if (
      (typeof HTMLImageElement !== "undefined" && image instanceof HTMLImageElement) ||
      (typeof HTMLCanvasElement !== "undefined" && image instanceof HTMLCanvasElement) ||
      (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap)
    ) {
      ctx.drawImage(image, 0, 0, size, size);
      return c.toDataURL("image/png");
    }
  } catch {
    // Ignore cross-origin or unreadable texture sources.
  }
  return null;
}

function getTextureSize(tex: THREE.Texture): { width: number; height: number } {
  const img = tex.image as { width?: number; height?: number; videoWidth?: number; videoHeight?: number } | undefined;
  if (!img) return { width: 0, height: 0 };
  return {
    width: img.width ?? img.videoWidth ?? 0,
    height: img.height ?? img.videoHeight ?? 0,
  };
}

function resolveResourcePath(src: string): string {
  if (!src || src === "/_api/asset/raw" || src.startsWith("blob:") || src.startsWith("data:")) {
    return "";
  }
  const clean = src.split("?")[0].split("#")[0];
  const idx = clean.lastIndexOf("/");
  return idx >= 0 ? clean.slice(0, idx + 1) : "";
}

const GLTF_MAG_FILTERS: Record<number, THREE.MagnificationTextureFilter> = {
  9728: THREE.NearestFilter,
  9729: THREE.LinearFilter,
};

const GLTF_MIN_FILTERS: Record<number, THREE.MinificationTextureFilter> = {
  9728: THREE.NearestFilter,
  9729: THREE.LinearFilter,
  9984: THREE.NearestMipmapNearestFilter,
  9985: THREE.LinearMipmapNearestFilter,
  9986: THREE.NearestMipmapLinearFilter,
  9987: THREE.LinearMipmapLinearFilter,
};

const GLTF_WRAPPINGS: Record<number, THREE.Wrapping> = {
  33071: THREE.ClampToEdgeWrapping,
  33648: THREE.MirroredRepeatWrapping,
  10497: THREE.RepeatWrapping,
};

function dataUriToBlob(uri: string): Blob {
  const comma = uri.indexOf(",");
  const header = uri.slice(5, comma);
  const body = uri.slice(comma + 1);
  const mime = header.split(";")[0] || "application/octet-stream";
  const isBase64 = header.includes(";base64");
  if (isBase64) {
    const bin = atob(body);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }
  return new Blob([decodeURIComponent(body)], { type: mime });
}

async function decodeBlobToTexture(blob: Blob): Promise<THREE.Texture> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob, {
        premultiplyAlpha: "none",
        colorSpaceConversion: "none",
      });
      const tex = new THREE.Texture(bitmap);
      tex.needsUpdate = true;
      return tex;
    } catch {
      try {
        const bitmap = await createImageBitmap(blob);
        const tex = new THREE.Texture(bitmap);
        tex.needsUpdate = true;
        return tex;
      } catch {
        // Fall through to data URL + HTMLImageElement fallback.
      }
    }
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"));
    reader.readAsDataURL(blob);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Image decode failed"));
    el.src = dataUrl;
  });

  const tex = new THREE.Texture(img);
  tex.needsUpdate = true;
  return tex;
}

async function main(): Promise<void> {
  if (!canvas) return;
  const isDark = await applyTheme();

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
    powerPreference: "high-performance",
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;

  const scene = new THREE.Scene();
  scene.background = null;
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envCache = new Map<EnvPreset, THREE.Texture | null>();
  envCache.set("none", null);

  function getEnvTexture(preset: EnvPreset): THREE.Texture | null {
    if (envCache.has(preset)) return envCache.get(preset) ?? null;
    let tex: THREE.Texture | null = null;
    if (preset === "studio") {
      const room = new RoomEnvironment();
      tex = pmrem.fromScene(room, 0.04).texture;
      room.dispose();
    } else if (preset !== "none") {
      const envScene = buildProceduralEnvScene(preset);
      tex = pmrem.fromScene(envScene, 0.04).texture;
      disposeProceduralEnvScene(envScene);
    }
    envCache.set(preset, tex);
    return tex;
  }

  const camera = new THREE.PerspectiveCamera(45, window.innerWidth / Math.max(1, window.innerHeight), 0.01, 200);
  camera.position.set(2.4, 1.8, 2.8);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 0.25;
  controls.maxDistance = 40;

  const hemiLight = new THREE.HemisphereLight(0xffffff, isDark ? 0x222228 : 0x888899, 0.7);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight(0xffffff, 1.4);
  scene.add(keyLight);

  const fillLight = new THREE.DirectionalLight(0xffffff, 0.35);
  scene.add(fillLight);

  const grid = new THREE.GridHelper(
    6,
    12,
    isDark ? 0x52525b : 0x9ca3af,
    isDark ? 0x27272a : 0xe5e7eb,
  );
  scene.add(grid);

  const lighting: LightingSettings = loadSavedLighting();

  function applyLightingSettings(): void {
    scene.environment = getEnvTexture(lighting.preset);
    scene.environmentIntensity = lighting.envIntensity;
    scene.environmentRotation.set(0, THREE.MathUtils.degToRad(lighting.envRotation), 0);

    hemiLight.intensity = lighting.ambientIntensity;
    hemiLight.color.set(lighting.ambientColor);
    const groundColor = new THREE.Color(lighting.ambientColor).multiplyScalar(isDark ? 0.18 : 0.45);
    hemiLight.groundColor.copy(groundColor);

    const rad = THREE.MathUtils.degToRad(lighting.keyAngle);
    keyLight.position.set(Math.cos(rad) * 5.6, 6, Math.sin(rad) * 5.6);
    keyLight.intensity = lighting.keyIntensity;

    fillLight.position.set(-Math.cos(rad) * 4.5, 2.5, -Math.sin(rad) * 4.5);
    fillLight.intensity = lighting.keyIntensity * 0.25;

    renderer.toneMappingExposure = lighting.exposure;
    syncLightingUI();
  }

  function syncLightingUI(): void {
    if (envPresetsEl) {
      envPresetsEl.querySelectorAll<HTMLButtonElement>("[data-preset]").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.preset === lighting.preset);
      });
    }
    if (rangeAmbient) rangeAmbient.value = String(lighting.ambientIntensity);
    if (valAmbient) valAmbient.textContent = lighting.ambientIntensity.toFixed(2);
    if (inputAmbientColor) inputAmbientColor.value = lighting.ambientColor;
    if (rangeEnv) rangeEnv.value = String(lighting.envIntensity);
    if (valEnv) valEnv.textContent = lighting.envIntensity.toFixed(2);
    if (rangeEnvRot) rangeEnvRot.value = String(lighting.envRotation);
    if (valEnvRot) valEnvRot.textContent = `${lighting.envRotation}°`;
    if (rangeKey) rangeKey.value = String(lighting.keyIntensity);
    if (valKey) valKey.textContent = lighting.keyIntensity.toFixed(2);
    if (rangeKeyAngle) rangeKeyAngle.value = String(lighting.keyAngle);
    if (valKeyAngle) valKeyAngle.textContent = `${lighting.keyAngle}°`;
    if (rangeExposure) rangeExposure.value = String(lighting.exposure);
    if (valExposure) valExposure.textContent = lighting.exposure.toFixed(2);
  }

  applyLightingSettings();

  let modelRoot: THREE.Object3D | null = null;
  let mixer: THREE.AnimationMixer | null = null;
  let wireframe = false;
  let gridVisible = true;
  let defaultDist = 3.0;
  let defaultTarget = new THREE.Vector3(0, 0, 0);

  let texMode: TexMode = "textured";
  let customTexture: THREE.Texture | null = null;
  let customFlipY = false;
  let customRepeat = 1;

  const originalMaterials = new WeakMap<THREE.Mesh, THREE.Material | THREE.Material[]>();
  const clonedMaterials: THREE.Material[] = [];
  const clayMaterial = new THREE.MeshStandardMaterial({
    color: 0xd4d4d8,
    roughness: 0.65,
    metalness: 0.05,
  });

  function clearClonedMaterials(): void {
    while (clonedMaterials.length > 0) {
      clonedMaterials.pop()?.dispose();
    }
  }

  function applyMaterialState(): void {
    if (!modelRoot) return;
    clearClonedMaterials();
    clayMaterial.wireframe = wireframe;

    modelRoot.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const orig = originalMaterials.get(mesh);
      if (!orig) return;

      if (texMode === "clay") {
        mesh.material = clayMaterial;
        return;
      }

      if (customTexture) {
        const cloneMat = (m: THREE.Material): THREE.Material => {
          const cloned = m.clone();
          clonedMaterials.push(cloned);
          if ("map" in cloned) {
            (cloned as THREE.MeshStandardMaterial).map = customTexture;
          }
          if ("color" in cloned && cloned.color instanceof THREE.Color) {
            cloned.color.setHex(0xffffff);
          }
          if ("wireframe" in cloned) {
            (cloned as THREE.MeshStandardMaterial).wireframe = wireframe;
          }
          cloned.needsUpdate = true;
          return cloned;
        };
        mesh.material = Array.isArray(orig) ? orig.map(cloneMat) : cloneMat(orig);
      } else {
        mesh.material = orig;
        const mats = Array.isArray(orig) ? orig : [orig];
        for (const m of mats) {
          if (m && "wireframe" in m) {
            (m as THREE.MeshStandardMaterial).wireframe = wireframe;
          }
        }
      }
    });

    btnTex?.classList.toggle("active", texMode === "clay" || customTexture !== null || panelTex?.classList.contains("open") === true);
    if (texModesEl) {
      texModesEl.querySelectorAll<HTMLButtonElement>("[data-texmode]").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.texmode === texMode);
      });
    }
  }

  function renderTextureList(textures: DetectedTexture[]): void {
    if (valTexCount) valTexCount.textContent = String(textures.length);
    if (!texListEl) return;
    texListEl.replaceChildren();

    if (textures.length === 0) {
      const empty = document.createElement("div");
      empty.className = "hint";
      empty.textContent = "No embedded textures found in this model. Load an image below to apply a texture.";
      texListEl.appendChild(empty);
      return;
    }

    for (const item of textures) {
      const row = document.createElement("div");
      row.className = "tex-item";
      if (item.thumbUrl) {
        const img = document.createElement("img");
        img.className = "tex-thumb";
        img.src = item.thumbUrl;
        img.alt = item.slot;
        row.appendChild(img);
      }
      const meta = document.createElement("div");
      meta.className = "tex-meta";
      const nameEl = document.createElement("div");
      nameEl.className = "tex-name";
      nameEl.textContent = `${item.slot}${item.name ? ` · ${item.name}` : ""}`;
      const dimEl = document.createElement("div");
      dimEl.className = "tex-dim";
      dimEl.textContent = item.width > 0 ? `${item.width} × ${item.height}` : "Texture";
      meta.appendChild(nameEl);
      meta.appendChild(dimEl);
      row.appendChild(meta);
      texListEl.appendChild(row);
    }
  }

  function prepareModelTextures(root: THREE.Object3D): DetectedTexture[] {
    const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const seen = new Set<THREE.Texture>();
    const detected: DetectedTexture[] = [];

    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      originalMaterials.set(mesh, mesh.material);

      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const geo = mesh.geometry;
      let needsUv1 = false;

      for (const m of mats) {
        if (!m) continue;
        const std = m as THREE.MeshStandardMaterial;
        for (const slot of TEXTURE_SLOTS) {
          const tex = std[slot.key] as THREE.Texture | null | undefined;
          if (!tex || !tex.isTexture) continue;
          tex.anisotropy = Math.max(tex.anisotropy || 1, maxAniso);
          if (slot.srgb && tex.colorSpace === THREE.NoColorSpace) {
            tex.colorSpace = THREE.SRGBColorSpace;
          }
          tex.needsUpdate = true;
          if (slot.key === "aoMap") needsUv1 = true;

          if (!seen.has(tex)) {
            seen.add(tex);
            const { width, height } = getTextureSize(tex);
            detected.push({
              texture: tex,
              slot: slot.label,
              name: tex.name || "",
              width,
              height,
              thumbUrl: makeTextureThumbnail(tex.image),
            });
          }
        }
        m.needsUpdate = true;
      }

      if (needsUv1 && geo?.attributes?.uv && !geo.attributes.uv1) {
        geo.setAttribute("uv1", geo.attributes.uv);
      }
    });

    return detected;
  }

  async function applyCustomTextureFile(file: File): Promise<void> {
    try {
      const bitmap = await createImageBitmap(file);
      if (customTexture) customTexture.dispose();
      const tex = new THREE.Texture(bitmap);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.flipY = customFlipY;
      tex.repeat.set(customRepeat, customRepeat);
      tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      tex.needsUpdate = true;
      customTexture = tex;
      texMode = "textured";
      applyMaterialState();
    } catch (err) {
      setStatus(`Failed to load texture: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function updateCustomTextureTransform(): void {
    if (!customTexture) return;
    customTexture.flipY = customFlipY;
    customTexture.repeat.set(customRepeat, customRepeat);
    customTexture.needsUpdate = true;
  }

  function disposeCurrentModel(): void {
    if (mixer) {
      mixer.stopAllAction();
      mixer = null;
    }
    clearClonedMaterials();
    if (!modelRoot) return;
    scene.remove(modelRoot);
    modelRoot.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry?.dispose();
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (m && m !== clayMaterial) m.dispose();
      }
    });
    modelRoot = null;
  }

  async function loadModelFromBuffer(buffer: ArrayBuffer, resourcePath: string): Promise<void> {
    setStatus("Loading 3D model…");
    disposeCurrentModel();

    const manager = new THREE.LoadingManager();
    manager.onError = (url) => {
      console.warn("Failed to load GLTF resource:", url);
    };

    const loader = new GLTFLoader(manager);
    const failedTextures: string[] = [];

    loader.register((parser) => {
      const textureCache = new Map<string, Promise<THREE.Texture | null>>();
      const sourceCache = new Map<number, Promise<THREE.Texture>>();

      return {
        name: "BowerbirdDirectTextureLoader",
        loadTexture(textureIndex: number): Promise<THREE.Texture> | null {
          const json = parser.json as {
            textures?: Array<{
              name?: string;
              source?: number;
              sampler?: number;
              extensions?: Record<string, { source?: number }>;
            }>;
            images?: Array<{
              name?: string;
              bufferView?: number;
              mimeType?: string;
              uri?: string;
            }>;
            samplers?: Array<{
              magFilter?: number;
              minFilter?: number;
              wrapS?: number;
              wrapT?: number;
            }>;
          };

          const textureDef = json.textures?.[textureIndex];
          if (!textureDef) return null;

          // Let KTX2Loader / BasisU handle compressed KTX2 textures if present.
          if (textureDef.extensions?.KHR_texture_basisu) {
            failedTextures.push(textureDef.name || `texture#${textureIndex} (KTX2/BasisU)`);
            return null;
          }

          const sourceIndex =
            textureDef.extensions?.EXT_texture_webp?.source ??
            textureDef.extensions?.EXT_texture_avif?.source ??
            textureDef.source;

          if (sourceIndex === undefined) return null;
          const sourceDef = json.images?.[sourceIndex];
          if (!sourceDef) return null;

          const isEmbeddedBuffer = sourceDef.bufferView !== undefined;
          const isDataUri = typeof sourceDef.uri === "string" && sourceDef.uri.startsWith("data:");
          if (!isEmbeddedBuffer && !isDataUri) {
            return null;
          }

          const cacheKey = `${sourceIndex}:${textureDef.sampler ?? -1}`;
          const existing = textureCache.get(cacheKey);
          if (existing) {
            return existing as Promise<THREE.Texture>;
          }

          let sourcePromise = sourceCache.get(sourceIndex);
          if (!sourcePromise) {
            sourcePromise = (async () => {
              let blob: Blob;
              if (sourceDef.bufferView !== undefined) {
                const bufferView = (await parser.getDependency("bufferView", sourceDef.bufferView)) as ArrayBuffer;
                blob = new Blob([bufferView], { type: sourceDef.mimeType || "image/png" });
              } else {
                blob = dataUriToBlob(sourceDef.uri!);
              }
              return decodeBlobToTexture(blob);
            })();
            sourceCache.set(sourceIndex, sourcePromise);
          }

          const promise = sourcePromise
            .then((baseTex) => {
              const tex = baseTex.clone();
              tex.image = baseTex.image;
              tex.flipY = false;
              tex.name = textureDef.name || sourceDef.name || "";
              const sampler = json.samplers?.[textureDef.sampler ?? -1] ?? {};
              tex.magFilter = GLTF_MAG_FILTERS[sampler.magFilter ?? 9729] ?? THREE.LinearFilter;
              tex.minFilter = GLTF_MIN_FILTERS[sampler.minFilter ?? 9987] ?? THREE.LinearMipmapLinearFilter;
              tex.wrapS = GLTF_WRAPPINGS[sampler.wrapS ?? 10497] ?? THREE.RepeatWrapping;
              tex.wrapT = GLTF_WRAPPINGS[sampler.wrapT ?? 10497] ?? THREE.RepeatWrapping;
              tex.generateMipmaps =
                tex.minFilter !== THREE.NearestFilter && tex.minFilter !== THREE.LinearFilter;
              tex.needsUpdate = true;
              parser.associations.set(tex, { textures: textureIndex });
              return tex;
            })
            .catch((err) => {
              console.warn("Failed to decode embedded GLB texture:", err);
              failedTextures.push(textureDef.name || sourceDef.name || `texture#${textureIndex}`);
              return null;
            });

          textureCache.set(cacheKey, promise);
          return promise as Promise<THREE.Texture>;
        },
      };
    });

    const gltf = await new Promise<GLTF>((resolve, reject) => {
      loader.parse(buffer, resourcePath, resolve, reject);
    });

    modelRoot = gltf.scene;
    const box = new THREE.Box3().setFromObject(modelRoot);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 1e-4);
    const scale = 2.0 / maxDim;

    modelRoot.scale.setScalar(scale);
    modelRoot.position.sub(center.multiplyScalar(scale));
    const scaledBox = new THREE.Box3().setFromObject(modelRoot);
    modelRoot.position.y -= scaledBox.min.y;
    const finalCenter = scaledBox.getCenter(new THREE.Vector3());
    finalCenter.y -= scaledBox.min.y;

    const detectedTextures = prepareModelTextures(modelRoot);
    renderTextureList(detectedTextures);

    scene.add(modelRoot);
    defaultTarget.copy(finalCenter);
    controls.target.copy(finalCenter);
    defaultDist = 3.2;
    camera.position.set(defaultDist * 0.75, finalCenter.y + defaultDist * 0.45, defaultDist * 0.85);
    controls.update();

    applyMaterialState();

    let meshCount = 0;
    let triCount = 0;
    modelRoot.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      meshCount++;
      const geo = mesh.geometry;
      if (geo.index) triCount += Math.floor(geo.index.count / 3);
      else if (geo.attributes.position) triCount += Math.floor(geo.attributes.position.count / 3);
    });

    if (gltf.animations.length > 0) {
      mixer = new THREE.AnimationMixer(modelRoot);
      mixer.clipAction(gltf.animations[0]).play();
    }

    if (infoEl) {
      const animLabel = gltf.animations.length > 0 ? ` · ${gltf.animations.length} anim` : "";
      const warnLabel = failedTextures.length > 0 ? ` · ${failedTextures.length} tex failed` : "";
      infoEl.textContent = `${meshCount} mesh · ${triCount.toLocaleString()} tris · ${detectedTextures.length} tex${animLabel}${warnLabel}`;
    }
    setStatus(null);
  }

  const resetCamera = () => {
    camera.position.set(defaultDist * 0.75, defaultTarget.y + defaultDist * 0.45, defaultDist * 0.85);
    controls.target.copy(defaultTarget);
    controls.update();
  };

  function togglePanel(target: HTMLElement | null, other: HTMLElement | null, btn: HTMLElement | null, otherBtn: HTMLElement | null): void {
    if (!target) return;
    const willOpen = !target.classList.contains("open");
    other?.classList.remove("open");
    otherBtn?.classList.remove("active");
    target.classList.toggle("open", willOpen);
    if (btn === btnTex) {
      btn?.classList.toggle("active", willOpen || texMode === "clay" || customTexture !== null);
    } else {
      btn?.classList.toggle("active", willOpen);
    }
  }

  btnGrid?.addEventListener("click", () => {
    gridVisible = !gridVisible;
    grid.visible = gridVisible;
    btnGrid.classList.toggle("active", gridVisible);
  });

  btnWire?.addEventListener("click", () => {
    wireframe = !wireframe;
    btnWire.classList.toggle("active", wireframe);
    applyMaterialState();
  });

  btnTex?.addEventListener("click", () => togglePanel(panelTex, panelLight, btnTex, btnLight));
  btnLight?.addEventListener("click", () => togglePanel(panelLight, panelTex, btnLight, btnTex));
  btnReset?.addEventListener("click", resetCamera);

  // Lighting panel events
  envPresetsEl?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-preset]");
    if (!btn?.dataset.preset) return;
    lighting.preset = btn.dataset.preset as EnvPreset;
    saveLighting(lighting);
    applyLightingSettings();
  });

  rangeAmbient?.addEventListener("input", () => {
    lighting.ambientIntensity = Number(rangeAmbient.value);
    saveLighting(lighting);
    applyLightingSettings();
  });

  inputAmbientColor?.addEventListener("input", () => {
    lighting.ambientColor = inputAmbientColor.value;
    saveLighting(lighting);
    applyLightingSettings();
  });

  document.querySelectorAll<HTMLButtonElement>(".swatch[data-color]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!btn.dataset.color) return;
      lighting.ambientColor = btn.dataset.color;
      saveLighting(lighting);
      applyLightingSettings();
    });
  });

  rangeEnv?.addEventListener("input", () => {
    lighting.envIntensity = Number(rangeEnv.value);
    saveLighting(lighting);
    applyLightingSettings();
  });

  rangeEnvRot?.addEventListener("input", () => {
    lighting.envRotation = Number(rangeEnvRot.value);
    saveLighting(lighting);
    applyLightingSettings();
  });

  rangeKey?.addEventListener("input", () => {
    lighting.keyIntensity = Number(rangeKey.value);
    saveLighting(lighting);
    applyLightingSettings();
  });

  rangeKeyAngle?.addEventListener("input", () => {
    lighting.keyAngle = Number(rangeKeyAngle.value);
    saveLighting(lighting);
    applyLightingSettings();
  });

  rangeExposure?.addEventListener("input", () => {
    lighting.exposure = Number(rangeExposure.value);
    saveLighting(lighting);
    applyLightingSettings();
  });

  btnLightReset?.addEventListener("click", () => {
    Object.assign(lighting, DEFAULT_LIGHTING);
    saveLighting(lighting);
    applyLightingSettings();
  });

  // Texture panel events
  texModesEl?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-texmode]");
    if (!btn?.dataset.texmode) return;
    texMode = btn.dataset.texmode as TexMode;
    applyMaterialState();
  });

  btnTexUpload?.addEventListener("click", () => inputTexFile?.click());
  inputTexFile?.addEventListener("change", () => {
    const file = inputTexFile.files?.[0];
    if (file) void applyCustomTextureFile(file);
    inputTexFile.value = "";
  });

  btnTexFlipY?.addEventListener("click", () => {
    customFlipY = !customFlipY;
    btnTexFlipY.textContent = `Flip Y: ${customFlipY ? "On" : "Off"}`;
    btnTexFlipY.classList.toggle("active", customFlipY);
    updateCustomTextureTransform();
  });

  texTilingEl?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-repeat]");
    if (!btn?.dataset.repeat) return;
    customRepeat = Number(btn.dataset.repeat) || 1;
    texTilingEl.querySelectorAll<HTMLButtonElement>("[data-repeat]").forEach((el) => {
      el.classList.toggle("active", el === btn);
    });
    updateCustomTextureTransform();
  });

  btnTexRestore?.addEventListener("click", () => {
    if (customTexture) {
      customTexture.dispose();
      customTexture = null;
    }
    texMode = "textured";
    applyMaterialState();
  });

  // Close panels on Escape or clicking canvas
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      panelLight?.classList.remove("open");
      panelTex?.classList.remove("open");
      btnLight?.classList.remove("active");
      btnTex?.classList.toggle("active", texMode === "clay" || customTexture !== null);
    }
  });

  canvas.addEventListener("pointerdown", () => {
    if (panelLight?.classList.contains("open") || panelTex?.classList.contains("open")) {
      panelLight?.classList.remove("open");
      panelTex?.classList.remove("open");
      btnLight?.classList.remove("active");
      btnTex?.classList.toggle("active", texMode === "clay" || customTexture !== null);
    }
  });

  // Drag & drop for textures or GLB models
  let dragDepth = 0;
  window.addEventListener("dragenter", (e) => {
    e.preventDefault();
    dragDepth++;
    dropOverlay?.classList.add("visible");
  });
  window.addEventListener("dragover", (e) => {
    e.preventDefault();
  });
  window.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlay?.classList.remove("visible");
  });
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropOverlay?.classList.remove("visible");
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    const name = file.name.toLowerCase();
    if (name.endsWith(".glb") || name.endsWith(".gltf")) {
      void file.arrayBuffer().then((buf) => loadModelFromBuffer(buf, "")).catch((err) => {
        setStatus(`Failed to load GLB: ${err instanceof Error ? err.message : String(err)}`);
      });
    } else if (file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp)$/i.test(name)) {
      void applyCustomTextureFile(file);
    }
  });

  window.addEventListener("resize", () => {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  });

  const params = new URLSearchParams(location.search);
  const src = params.get("url") || "/_api/asset/raw";

  try {
    const res = await fetch(src);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buffer = await res.arrayBuffer();
    await loadModelFromBuffer(buffer, resolveResourcePath(src));
  } catch (err) {
    setStatus(`Failed to load GLB: ${err instanceof Error ? err.message : String(err)}`);
  }

  const clock = new THREE.Clock();
  function animate(): void {
    requestAnimationFrame(animate);
    const dt = clock.getDelta();
    if (mixer) mixer.update(dt);
    controls.update();
    renderer.render(scene, camera);
  }
  animate();
}

void main();
