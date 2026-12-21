import * as THREE from 'three';
import type { QualityPresetConfig, RenderStats } from '../data/types';

/**
 * Wraps Three.js WebGLRenderer with quality preset management, responsive
 * container/window resizing, and per-frame render statistics capture.
 */
export class RendererManager {
  readonly renderer: THREE.WebGLRenderer;
  readonly domElement: HTMLCanvasElement;

  private readonly container: HTMLElement;
  private quality: QualityPresetConfig;
  private width = 1;
  private height = 1;
  private resizeObserver: ResizeObserver | null = null;
  private disposed = false;
  private contextLost = false;
  private readonly contextLostListeners = new Set<() => void>();
  private readonly contextRestoredListeners = new Set<() => void>();
  private lastStats: RenderStats = {
    drawCalls: 0,
    triangles: 0,
    geometries: 0,
    textures: 0,
  };

  constructor(container: HTMLElement, quality: QualityPresetConfig) {
    this.container = container;
    this.quality = quality;

    this.renderer = new THREE.WebGLRenderer({
      antialias: quality.antialias,
      powerPreference: 'high-performance',
    });

    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.info.autoReset = true;

    this.domElement = this.renderer.domElement;
    this.domElement.style.display = 'block';
    this.domElement.style.width = '100%';
    this.domElement.style.height = '100%';

    this.container.appendChild(this.domElement);
    this.applyQuality(quality);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.resize();
      });
      this.resizeObserver.observe(this.container);
    }
    window.addEventListener('resize', this.handleWindowResize);
    // Three.js already calls preventDefault() and rebuilds its own state.
    // These listeners only tell the app so it can inform the user.
    this.domElement.addEventListener(
      'webglcontextlost',
      this.handleContextLost,
    );
    this.domElement.addEventListener(
      'webglcontextrestored',
      this.handleContextRestored,
    );
  }

  isContextLost(): boolean {
    return this.contextLost;
  }

  onContextLost(cb: () => void): () => void {
    this.contextLostListeners.add(cb);
    return () => {
      this.contextLostListeners.delete(cb);
    };
  }

  onContextRestored(cb: () => void): () => void {
    this.contextRestoredListeners.add(cb);
    return () => {
      this.contextRestoredListeners.delete(cb);
    };
  }

  applyQuality(quality: QualityPresetConfig): void {
    if (this.disposed) {
      return;
    }
    this.quality = quality;
    this.renderer.shadowMap.enabled = quality.shadowsEnabled;
    this.renderer.shadowMap.needsUpdate = true;
    this.resize();
  }

  resize(): void {
    if (this.disposed) {
      return;
    }
    const rect = this.container.getBoundingClientRect();
    const nextWidth = Math.max(1, Math.floor(rect.width || window.innerWidth));
    const nextHeight = Math.max(
      1,
      Math.floor(rect.height || window.innerHeight),
    );
    const isMobile =
      window.matchMedia?.('(pointer: coarse)').matches ||
      /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
    const devicePixelRatio = window.devicePixelRatio || 1;
    const pixelRatio = Math.min(
      devicePixelRatio,
      this.quality.maxPixelRatio,
      isMobile ? 1.5 : 2.0,
    );

    this.width = nextWidth;
    this.height = nextHeight;

    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(nextWidth, nextHeight, false);
  }

  /**
   * Adjusts ACES filmic tone-mapping exposure, clamped to [0.75, 1.3].
   */
  setExposure(exposure: number): void {
    if (this.disposed || !Number.isFinite(exposure)) {
      return;
    }
    this.renderer.toneMappingExposure = THREE.MathUtils.clamp(
      exposure,
      0.75,
      1.3,
    );
  }

  getSize(): { width: number; height: number } {
    return {
      width: this.width,
      height: this.height,
    };
  }

  getRenderStats(): RenderStats {
    return { ...this.lastStats };
  }

  render(scene: THREE.Scene, camera: THREE.Camera): void {
    if (this.disposed || this.contextLost) {
      return;
    }
    this.renderer.render(scene, camera);
    const { render, memory } = this.renderer.info;
    this.lastStats = {
      drawCalls: render.calls,
      triangles: render.triangles,
      geometries: memory.geometries,
      textures: memory.textures,
    };
  }

  /**
   * Renders the scene immediately and returns a PNG data URL of the canvas.
   */
  captureScreenshot(scene: THREE.Scene, camera: THREE.Camera): string {
    if (this.disposed || this.contextLost) {
      return '';
    }
    this.render(scene, camera);
    return this.domElement.toDataURL('image/png');
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    window.removeEventListener('resize', this.handleWindowResize);
    this.domElement.removeEventListener(
      'webglcontextlost',
      this.handleContextLost,
    );
    this.domElement.removeEventListener(
      'webglcontextrestored',
      this.handleContextRestored,
    );
    this.contextLostListeners.clear();
    this.contextRestoredListeners.clear();
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    this.renderer.dispose();
    if (this.domElement.parentNode === this.container) {
      this.container.removeChild(this.domElement);
    }
  }

  private readonly handleWindowResize = (): void => {
    this.resize();
  };

  private readonly handleContextLost = (): void => {
    this.contextLost = true;
    for (const listener of this.contextLostListeners) {
      listener();
    }
  };

  private readonly handleContextRestored = (): void => {
    this.contextLost = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.resize();
    for (const listener of this.contextRestoredListeners) {
      listener();
    }
  };
}
