import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { type Asset, uploadGeneratedThumbnail } from "../lib/api";
import { applySourceOrientation } from "../lib/modelOrientation";
import { PREVIEW_MAX_ATTEMPTS, PREVIEW_RETRY_MS, PREVIEW_SETTLE_MS, previewQueue } from "../lib/previewQueue";
import type { PreviewQueue, PreviewQueueStats } from "../lib/previewQueue";
import { ResolvedTheme } from "../lib/settings";
import { snapshotCache } from "../lib/snapshotCache";
import { snapshotDataUrlToBlob } from "../lib/snapshotDataUrl";
import { acquireSnapshotRenderer, snapshotPixelRatio, snapshotSize } from "../lib/snapshotRenderer";
import { stepSizeNotice } from "../lib/step/parseStepInWorker";
import { useStableCallback } from "../lib/useStableCallback";
import {
  ensureNotCancelled,
  loadUntransformedForExt,
  PreviewCancelledError,
} from "../lib/viewerDrivers";
import type { StepLoadReport } from "../lib/viewerDrivers";

// Re-exported, not redeclared: `ui/asset-grid/preview.tsx` and the STEP test
// catch this class by identity, and the one thrown by the load path has to be
// the same one they catch.
export { PreviewCancelledError } from "../lib/viewerDrivers";

// The app's 6.0 secondary button, byte-identical to the local
// `BUTTON_SECONDARY` in `ProjectLanding`, `ProjectPickerDialog`,
// `AttachFilesControl`, `ImagePickerDialog` and `ProjectEnrichControl`. Hoisted
// once and exported so both "Generate preview" chips (here and
// `LightBurnPreview`) cannot drift apart again.
export const SECONDARY_BUTTON =
  "inline-flex items-center gap-1.5 rounded-md border border-panel-strong px-3 py-2 text-sm transition-colors hover:bg-panel-soft disabled:opacity-60";

type ModelViewerProps = { url: string; ext: string; assetId?: string; theme: ResolvedTheme };

type ModelPalette = {
  color: THREE.Color;
  emissive: THREE.Color;
  emissiveIntensity: number;
  metalness: number;
  roughness: number;
};

function readCssColorVar(name: string, fallback: string) {
  if (typeof window === "undefined") return new THREE.Color(fallback);
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return new THREE.Color(value || fallback);
}

function paletteForTheme(theme: ResolvedTheme): ModelPalette {
  const fallback =
    theme === "neon"
      ? "#b6ff2b"
      : theme === "purple"
        ? "#c77dff"
        : theme === "blue"
          ? "#74d4ff"
          : theme === "dark"
            ? "#e2e8f0"
            : "#cbd5e1";
  const emissiveFallback =
    theme === "neon"
      ? "#3a7a1a"
      : theme === "purple"
        ? "#6a2da8"
        : theme === "blue"
          ? "#1f5c9a"
          : theme === "dark"
            ? "#475569"
            : "#94a3b8";
  return {
    color: readCssColorVar("--mv-model-color", fallback),
    emissive: readCssColorVar("--mv-model-emissive", emissiveFallback),
    emissiveIntensity:
      theme === "neon" || theme === "purple" || theme === "blue"
        ? 0.35
        : theme === "dark"
          ? 0.08
          : 0.05,
    metalness: 0.2,
    roughness: theme === "neon" || theme === "purple" || theme === "blue" ? 0.6 : 0.8,
  };
}

function applyThemeToObject(obj: THREE.Object3D, palette: ModelPalette) {
  obj.traverse(child => {
    if (!(child instanceof THREE.Mesh)) return;
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    materials.forEach(mat => {
      const typed = mat as THREE.MeshStandardMaterial;
      if (typed.color) typed.color.copy(palette.color);
      if (typed.emissive) {
        typed.emissive.copy(palette.emissive);
        typed.emissiveIntensity = palette.emissiveIntensity;
      }
      if (typeof typed.metalness === "number") typed.metalness = palette.metalness;
      if (typeof typed.roughness === "number") typed.roughness = palette.roughness;
      mat.needsUpdate = true;
    });
  });
}

export default function ModelViewer({ url, ext, assetId, theme }: ModelViewerProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [viewError, setViewError] = useState<string | null>(null);
  const [sizeNotice, setSizeNotice] = useState<string | null>(null);
  const [stepStatus, setStepStatus] = useState<string | null>(null);

  useEffect(() => {
    let disposed = false;
    let activeObject: THREE.Object3D | null = null;
    const controller = new AbortController();
    const mount = mountRef.current; 
    if (!mount) return;
    const palette = paletteForTheme(theme);
    setViewError(null);
    setSizeNotice(null);
    setStepStatus(null);
    // Progress callbacks outlive the modal: a disposed viewer must stay silent.
    const stepReport: StepLoadReport = {
      onSize: (bytes: number) => {
        if (!disposed) setSizeNotice(stepSizeNotice(bytes));
      },
      onStatus: (status: string | null) => {
        if (!disposed) setStepStatus(status);
      },
    };
    const reportError = (message: string) => {
      if (!disposed) {
        setViewError(message);
      }
    };

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(snapshotPixelRatio());
    renderer.setSize(mount.clientWidth || 300, mount.clientHeight || 300);
    mount.appendChild(renderer.domElement);

    scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1.6));
    scene.add(new THREE.AmbientLight(0xffffff, 0.9));
    const dir1 = new THREE.DirectionalLight(0xffffff, 1.4);
    dir1.position.set(3, 6, 2);
    const dir2 = new THREE.DirectionalLight(0xffffff, 1.2);
    dir2.position.set(-4, -2, 3);
    scene.add(dir1);
    scene.add(dir2);
    camera.position.set(1, 1, 3);

    let controls: any;
    let teardown: (() => void) | undefined;
    const storageKey = assetId ? `mv-view-${assetId}` : null;

    const loadSavedView = () => {
      if (!storageKey || typeof window === "undefined") return false;
      try {
        const raw = window.localStorage.getItem(storageKey);
        if (!raw) return false;
        const data = JSON.parse(raw);
        if (!Array.isArray(data?.position) || !Array.isArray(data?.target)) return false;
        camera.position.fromArray(data.position);
        controls?.target.fromArray(data.target);
        controls?.update();
        return true;
      } catch (err) {
        console.warn("Failed to load saved view", err);
        return false;
      }
    };

    const saveView = () => {
      if (!storageKey || typeof window === "undefined" || !controls) return;
      try {
        const payload = {
          position: camera.position.toArray(),
          target: controls.target.toArray(),
        };
        window.localStorage.setItem(storageKey, JSON.stringify(payload));
      } catch {}
    };

    (async () => {
      try {
        const { OrbitControls } = await import("three/examples/jsm/controls/OrbitControls.js");
        controls = new OrbitControls(camera, renderer.domElement);
        controls.enableDamping = true;
        controls.dampingFactor = 0.05;
        controls.enablePan = true;
        controls.target.set(0, 0, 0);
        controls.addEventListener("change", saveView);

        const centerSceneOn = (box: THREE.Box3) => {
          const size = box.getSize(new THREE.Vector3());
          const center = box.getCenter(new THREE.Vector3());
          const radius = Math.max(size.x, size.y, size.z) || 1;
          if (!loadSavedView()) {
            camera.position.copy(center).add(new THREE.Vector3(radius * 1.8, radius * 1.2, radius * 1.8));
            camera.lookAt(center);
            controls?.target.copy(center);
            controls?.update();
          }
        };

        const e = (ext || "").toLowerCase();

        try {
          // A suffix no driver opens throws here and is reported below; a viewer
          // that cannot load a file says so rather than rendering nothing.
          const obj = await loadObjectFromAsset(e, url, controller.signal, stepReport);
          if (disposed) {
            disposeObject3D(obj);
            return;
          }
          applyThemeToObject(obj, palette);
          activeObject = obj;
          scene.add(obj);
          const box = new THREE.Box3().setFromObject(obj);
          if (!box.isEmpty()) {
            centerSceneOn(box);
          }
        } catch (err) {
          // Closing the modal aborts the load; that is not a failure to report.
          if (controller.signal.aborted) return;
          console.error("Viewer asset load failed:", err);
          // The error overlay must not sit under a stale "Parsing..." pill.
          setStepStatus(null);
          reportError("Preview failed to load.");
        }
      } catch (err) {
        console.error("Viewer init failed:", err);
      }

      const onResize = () => {
        if (!mount) return;
        const w = mount.clientWidth || 300;
        const h = mount.clientHeight || 300;
        renderer.setSize(w, h);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      };
      window.addEventListener("resize", onResize);
      teardown = () => window.removeEventListener("resize", onResize);

      const animate = () => {
        if (disposed) return;
        renderer.render(scene, camera);
        requestAnimationFrame(animate);
      };
      animate();
    })();

  return () => {
    controller.abort();
    disposed = true;
    try {
      teardown?.();
      mount.removeChild(renderer.domElement);
    } catch {}
    if (activeObject) {
      disposeObject3D(activeObject);
    }
    try {
      controls?.removeEventListener("change", saveView);
      controls?.dispose();
    } catch {}
    try {
      renderer.forceContextLoss?.();
    } catch {}
    renderer.dispose();
  };
}, [url, ext, assetId, theme]);

  return (
    <div
      ref={mountRef}
      className="w-full h-full bg-panel-soft rounded-md overflow-hidden relative"
    >
      {viewError && (
        <div className="absolute inset-0 flex items-center justify-center px-4 text-center text-sm font-medium text-danger bg-panel-overlay">
          {viewError}
        </div>
      )}
      {stepStatus && (
        <div className="pointer-events-none absolute left-2 top-2 rounded-md bg-panel-overlay px-2 py-1 text-xs font-medium text-muted">
          {stepStatus}
        </div>
      )}
      <StepSizeNotice notice={sizeNotice} />
    </div>
  );
}

/** Input-only STEP progress UI, split out so it can render without WebGL. */
export function StepSizeNotice({ notice }: { notice: string | null }) {
  if (!notice) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-panel-overlay px-3 py-2 text-xs font-medium text-warning">
      {notice}
    </div>
  );
}

type SnapshotState = "idle" | "loading" | "error" | "skipped";

export type SnapshotJob = (
  url: string,
  ext: string,
  width: number,
  height: number,
  theme: ResolvedTheme,
  signal: AbortSignal,
) => Promise<string>;

type ModelSnapshotProps = ModelViewerProps & {
  mode?: "automatic" | "on-demand";
  queue?: PreviewQueue;
  job?: SnapshotJob;
  /** Hands the persisted asset (fresh thumb_url) back to the caller's asset state. */
  onThumbnailSaved?: (asset: Asset) => void;
  /** `false` silences the four status strings for a host with no room to say
   *  them (a bundle row's cover cell); the snapshot itself still renders. */
  showStatus?: boolean;
};

function noopThumbnailSaved(_asset: Asset) {}

export function ModelSnapshot({
  url,
  ext,
  assetId,
  mode = "automatic",
  queue = previewQueue,
  job = generateModelSnapshot,
  onThumbnailSaved,
  showStatus = true,
}: ModelSnapshotProps) {
  const notifySaved = useStableCallback(onThumbnailSaved ?? noopThumbnailSaved);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [snapshot, setSnapshot] = useState<string | null>(null);
  const [state, setState] = useState<SnapshotState>("idle");
  const [requested, setRequested] = useState(mode === "automatic");

  useEffect(() => {
    if (mode === "automatic") setRequested(true);
  }, [mode]);

  useEffect(() => {
    let observer: IntersectionObserver | null = null;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let attempts = 0;
    const controller = new AbortController();
    const cacheKey = assetId ? `asset:${assetId}` : url;
    const cached = snapshotCache.get(cacheKey);
    if (cached !== undefined) {
      setSnapshot(cached);
      return () => controller.abort();
    }
    /** A dropped-but-visible card retries a bounded number of times instead of stranding. */
    const handleNoResult = (before: PreviewQueueStats) => {
      const stats = queue.getStats();
      if (stats.exhausted) {
        setState("skipped");
        return;
      }
      if (stats.timedOut > before.timedOut) {
        // A pathological model must not be re-run and burn the session budget.
        // Safe because drop/deny/abort all resolve synchronously (or are
        // pre-filtered above), so a `timedOut` delta across this await can only
        // be this job's own timeout.
        setState("error");
        return;
      }
      if (attempts >= PREVIEW_MAX_ATTEMPTS) {
        setState("error");
        return;
      }
      attempts += 1;
      setState("idle");
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void load();
      }, PREVIEW_RETRY_MS * attempts);
    };
    const load = async () => {
      const container = containerRef.current;
      if (!container) return;
      setState("loading");
      try {
        const rect = container.getBoundingClientRect();
        const width = Math.max(120, Math.floor(rect.width || 240));
        const height = Math.max(120, Math.floor(rect.height || 180));
        const before = queue.getStats();
        const image = await queue.enqueue({
          signal: controller.signal,
          run: signal => job(url, ext, width, height, "light", signal),
        });
        if (controller.signal.aborted) return;
        if (image === null) {
          handleNoResult(before);
          return;
        }
        // Only after the abort check: a job whose card unmounted must never
        // write a snapshot that nothing is going to show.
        snapshotCache.set(cacheKey, image);
        setSnapshot(image);
        setState("idle");
        if (assetId) {
          try {
            const updated = await uploadGeneratedThumbnail(assetId, snapshotDataUrlToBlob(image));
            if (controller.signal.aborted) return;
            // The grid must swap to the persisted thumbnail without a reload.
            notifySaved(updated);
          } catch (err) {
            console.warn("Generated preview could not be persisted:", err);
            // The cache write precedes this POST, so a hit would skip the retry.
            snapshotCache.delete(cacheKey);
          }
        }
      } catch (err) {
        if (controller.signal.aborted || err instanceof PreviewCancelledError) return;
        console.warn("Snapshot generation failed:", err);
        setState("error");
      }
    };
    if (!requested) {
      setState("idle");
      return () => controller.abort();
    }
    if (mode === "automatic" && typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        observer?.disconnect();
        // Dwell: a card that scrolls away before this fires never enqueues.
        settleTimer = setTimeout(() => { void load(); }, PREVIEW_SETTLE_MS);
      }, { rootMargin: "240px" });
      if (containerRef.current) observer.observe(containerRef.current);
    } else {
      void load();
    }
    return () => {
      controller.abort();
      observer?.disconnect();
      if (settleTimer !== null) clearTimeout(settleTimer);
      if (retryTimer !== null) clearTimeout(retryTimer);
    };
  }, [url, ext, assetId, mode, requested, queue, job, notifySaved]);

  // One flat chain rather than nested ternaries, so each state is one line.
  // The on-demand button sits above the `showStatus` gate on purpose: it is an
  // affordance, not a status, and hiding it would leave the host with no way to
  // ask for a preview at all.
  function previewChip(): React.ReactNode {
    if (snapshot) {
      return <img src={snapshot} alt="Preview" className="w-full h-full object-cover" />;
    }
    if (mode === "on-demand" && !requested) {
      return (
        <button
          type="button"
          className={SECONDARY_BUTTON}
          onClick={event => { event.stopPropagation(); setRequested(true); }}
        >
          Generate preview
        </button>
      );
    }
    if (!showStatus) return null;
    if (state === "loading") return <span className="text-xs text-muted">Generating preview...</span>;
    if (state === "skipped") return <span className="text-xs text-muted">Preview budget reached</span>;
    if (state === "error") return <span className="text-xs text-muted">Preview unavailable</span>;
    return <span className="text-xs text-muted">Waiting to generate preview...</span>;
  }

  return (
    <div
      ref={containerRef}
      className="w-full h-full bg-panel-soft flex items-center justify-center rounded-md overflow-hidden"
    >
      {previewChip()}
    </div>
  );
}

/**
 * Renders a snapshot for one asset. Cancellation is cooperative: it is checked
 * at await boundaries (asset load, renderer-lock wait), and the STEP parse runs
 * in a worker that gets terminated on abort, as does the STEP/3MF download. It
 * still cannot interrupt a renderer draw, a `toDataURL` readback, or the
 * STL/OBJ XHR loads (three's loaders take no signal).
 *
 * `export`ed because a bundle cover with no image is rendered on create
 * (`ui/review/bundleCovers.ts`), through the preview queue like every other
 * job: the same budgets have to bound a background render.
 *
 * The returned PNG is the clamped DEVICE-sized buffer at `min(dpr, 2)`, not the
 * logical box that was asked for. Measured at the ceiling: `1024x1024` logical
 * at dpr 1 is a 1024 buffer, 14.8 ms and 43.5 KB per snapshot; the same cover at
 * dpr 2 is clamped to 512 logical, so it stays at the 1024 device buffer it
 * already produced before the clamp existed.
 */
export async function generateModelSnapshot(
  url: string,
  ext: string,
  width: number,
  height: number,
  theme: ResolvedTheme,
  signal?: AbortSignal
) {
  const normalized = (ext || "").toLowerCase();
  ensureNotCancelled(signal);
  const object = await loadObjectFromAsset(normalized, url, signal);
  try {
    ensureNotCancelled(signal);
    applyThemeToObject(object, paletteForTheme(theme));
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1.2));
    scene.add(new THREE.AmbientLight(0xffffff, 0.8));
    // The callers pass LOGICAL (CSS) pixels: the card's own box, or the cover
    // constant. The renderer multiplies by the dense-display ratio itself, so the
    // clamp has to be applied to that PRODUCT, and applied HERE so the card and
    // `primeModelCovers` cannot disagree about what a snapshot costs.
    const ratio = snapshotPixelRatio();
    const size = snapshotSize(width, height, ratio);
    const camera = new THREE.PerspectiveCamera(45, size.width / size.height, 0.1, 1000);
    ensureNotCancelled(signal);
    const { renderer, release } = await acquireSnapshotRenderer();
    try {
      ensureNotCancelled(signal);
      // The ratio is set immediately before `setSize` and nothing may be inserted
      // between them: the renderer is shared, so a stale ratio from an earlier job
      // would silently change this job's buffer size.
      renderer.setPixelRatio(ratio);
      renderer.setSize(size.width, size.height, false);
      scene.add(object);

      const box = new THREE.Box3().setFromObject(object);
      if (!box.isEmpty()) {
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const radius = Math.max(size.x, size.y, size.z) || 1;
        camera.position.copy(center).add(new THREE.Vector3(radius * 1.8, radius * 1.3, radius * 1.6));
        camera.lookAt(center);
      } else {
        camera.position.set(1, 1, 3);
        camera.lookAt(new THREE.Vector3(0, 0, 0));
      }

      renderer.render(scene, camera);
      return renderer.domElement.toDataURL("image/png");
    } finally {
      release();
    }
  } finally {
    disposeObject3D(object);
  }
}

/**
 * The one doorway to a preview object: the driver map in `lib/viewerDrivers.ts`
 * owns which loader runs and which way its coordinates point up, then
 * modelOrientation.ts normalises that source up-axis once, here and nowhere else.
 *
 * There is no `null` return. A suffix the vocabulary gives no driver is a
 * failure to report, not an empty preview to render silently.
 */
export async function loadObjectFromAsset(
  ext: string,
  url: string,
  signal?: AbortSignal,
  report?: StepLoadReport
): Promise<THREE.Object3D> {
  const object = await loadUntransformedForExt(ext, url, signal, report);
  return applySourceOrientation(object, ext);
}

function disposeObject3D(obj: THREE.Object3D) {
  obj.traverse(child => {
    if (child instanceof THREE.Mesh) {
      child.geometry?.dispose();
      if (Array.isArray(child.material)) {
        child.material.forEach(mat => mat.dispose());
      } else {
        child.material?.dispose();
      }
    }
  });
}
