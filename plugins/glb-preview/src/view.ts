import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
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

const canvas = document.getElementById("stage") as HTMLCanvasElement | null;
const statusEl = document.getElementById("status");
const infoEl = document.getElementById("info");
const btnGrid = document.getElementById("btn-grid");
const btnWire = document.getElementById("btn-wire");
const btnReset = document.getElementById("btn-reset");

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
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = envTex;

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
  keyLight.position.set(4, 6, 4);
  scene.add(keyLight);

  const grid = new THREE.GridHelper(
    6,
    12,
    isDark ? 0x52525b : 0x9ca3af,
    isDark ? 0x27272a : 0xe5e7eb,
  );
  scene.add(grid);

  let modelRoot: THREE.Object3D | null = null;
  let mixer: THREE.AnimationMixer | null = null;
  let wireframe = false;
  let gridVisible = true;
  let defaultDist = 3.0;

  const resetCamera = () => {
    camera.position.set(defaultDist * 0.75, defaultDist * 0.55, defaultDist * 0.85);
    controls.target.set(0, 0, 0);
    controls.update();
  };

  btnGrid?.addEventListener("click", () => {
    gridVisible = !gridVisible;
    grid.visible = gridVisible;
    btnGrid.classList.toggle("active", gridVisible);
  });

  btnWire?.addEventListener("click", () => {
    wireframe = !wireframe;
    btnWire.classList.toggle("active", wireframe);
    if (!modelRoot) return;
    modelRoot.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (m && "wireframe" in m) {
          (m as THREE.MeshStandardMaterial).wireframe = wireframe;
        }
      }
    });
  });

  btnReset?.addEventListener("click", resetCamera);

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

    const loader = new GLTFLoader();
    const gltf = await new Promise<import("three/examples/jsm/loaders/GLTFLoader.js").GLTF>((resolve, reject) => {
      loader.parse(buffer, "", resolve, reject);
    });

    modelRoot = gltf.scene;
    const box = new THREE.Box3().setFromObject(modelRoot);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 1e-4);
    const scale = 2.0 / maxDim;

    modelRoot.scale.setScalar(scale);
    modelRoot.position.sub(center.multiplyScalar(scale));
    // Sit the model cleanly on the grid plane (y = 0)
    const scaledBox = new THREE.Box3().setFromObject(modelRoot);
    modelRoot.position.y -= scaledBox.min.y;
    const finalCenter = scaledBox.getCenter(new THREE.Vector3());
    finalCenter.y -= scaledBox.min.y;

    scene.add(modelRoot);
    controls.target.copy(finalCenter);
    defaultDist = 3.2;
    camera.position.set(defaultDist * 0.75, finalCenter.y + defaultDist * 0.45, defaultDist * 0.85);
    controls.update();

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
      infoEl.textContent = `${meshCount} mesh · ${triCount.toLocaleString()} tris${animLabel}`;
    }
    setStatus(null);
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
