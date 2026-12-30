import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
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
  private pixelRatio = 1;
  private composer: EffectComposer | null = null;
  private composerRenderTarget: THREE.WebGLRenderTarget | null = null;
  private composerSamples = 0;
  private renderPass: RenderPass | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private outputPass: OutputPass | null = null;
  private lastScene: THREE.Scene | null = null;
  private lastCamera: THREE.Camera | null = null;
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
    if (quality.postProcessing) {
      const desiredSamples = this.getComposerSamples();
      if (this.composer && this.composerSamples !== desiredSamples) {
        this.disposeComposer();
      }
      if (
        !this.composer &&
        !this.contextLost &&
        this.lastScene &&
        this.lastCamera
      ) {
        this.ensureComposer(this.lastScene, this.lastCamera);
      }
    } else {
      this.disposeComposer();
    }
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
    this.pixelRatio = pixelRatio;

    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(nextWidth, nextHeight, false);
    if (this.composer) {
      this.composer.setPixelRatio(pixelRatio);
      this.composer.setSize(nextWidth, nextHeight);
    }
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
    this.lastScene = scene;
    this.lastCamera = camera;
    if (this.quality.postProcessing) {
      const composer = this.ensureComposer(scene, camera);
      this.renderer.info.reset();
      composer.render();
    } else {
      this.renderer.render(scene, camera);
    }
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
    this.disposeComposer();
    this.lastScene = null;
    this.lastCamera = null;
    this.renderer.dispose();
    if (this.domElement.parentNode === this.container) {
      this.container.removeChild(this.domElement);
    }
  }

  private getComposerSamples(): number {
    return this.renderer.capabilities.isWebGL2 && this.quality.antialias
      ? 4
      : 0;
  }

  private ensureComposer(
    scene: THREE.Scene,
    camera: THREE.Camera,
  ): EffectComposer {
    const samples = this.getComposerSamples();
    if (this.composer && this.renderPass && this.composerSamples === samples) {
      this.renderPass.scene = scene;
      this.renderPass.camera = camera;
      return this.composer;
    }

    if (this.composer) {
      this.disposeComposer();
    }

    const renderTarget = new THREE.WebGLRenderTarget(this.width, this.height, {
      type: THREE.HalfFloatType,
      samples,
    });
    renderTarget.texture.name = 'EffectComposer.rt1';

    const composer = new EffectComposer(this.renderer, renderTarget);
    const renderPass = new RenderPass(scene, camera);
    const bloomPass = new UnrealBloomPass(
      new THREE.Vector2(this.width, this.height),
      0.35, // strength
      0.4, // radius
      0.88, // threshold
    );
    // Defense-in-depth: sanitize non-finite HDR texels (NaN/Inf) before the 5-level
    // separable bloom blur so an isolated bad fragment can never spread across the viewport.
    bloomPass.materialHighPassFilter.fragmentShader =
      bloomPass.materialHighPassFilter.fragmentShader.replace(
        'vec4 texel = texture2D( tDiffuse, vUv );',
        `vec4 texel = texture2D( tDiffuse, vUv );
        texel.r = (texel.r >= 0.0 && texel.r <= 64.0) ? texel.r : 0.0;
        texel.g = (texel.g >= 0.0 && texel.g <= 64.0) ? texel.g : 0.0;
        texel.b = (texel.b >= 0.0 && texel.b <= 64.0) ? texel.b : 0.0;
        texel.a = (texel.a >= 0.0 && texel.a <= 1.0) ? texel.a : 1.0;`,
      );
    bloomPass.materialHighPassFilter.needsUpdate = true;
    const outputPass = new OutputPass();
    // Defense-in-depth: sanitize non-finite HDR texels (NaN/Inf) in readBuffer before
    // tone mapping so an isolated NaN fragment on any GPU can never corrupt OutputPass.
    outputPass.material.fragmentShader =
      outputPass.material.fragmentShader.replace(
        'gl_FragColor = texture2D( tDiffuse, vUv );',
        `vec4 texel = texture2D( tDiffuse, vUv );
        bool rgbFinite =
          (texel.r >= -65504.0 && texel.r <= 65504.0) &&
          (texel.g >= -65504.0 && texel.g <= 65504.0) &&
          (texel.b >= -65504.0 && texel.b <= 65504.0);
        texel.rgb = rgbFinite ? clamp(texel.rgb, vec3(0.0), vec3(64.0)) : vec3(0.0);
        texel.a = (texel.a >= 0.0 && texel.a <= 1.0) ? texel.a : 1.0;
        gl_FragColor = texel;`,
      );
    outputPass.material.needsUpdate = true;

    composer.addPass(renderPass);
    composer.addPass(bloomPass);
    composer.addPass(outputPass);
    composer.setPixelRatio(this.pixelRatio);
    composer.setSize(this.width, this.height);

    this.composer = composer;
    this.composerRenderTarget = renderTarget;
    this.composerSamples = samples;
    this.renderPass = renderPass;
    this.bloomPass = bloomPass;
    this.outputPass = outputPass;
    this.renderer.info.autoReset = false;

    return composer;
  }

  private disposeComposer(): void {
    if (this.bloomPass) {
      this.bloomPass.dispose();
      this.bloomPass = null;
    }
    if (this.outputPass) {
      this.outputPass.dispose();
      this.outputPass = null;
    }
    if (this.renderPass) {
      this.renderPass.dispose();
      this.renderPass = null;
    }
    if (this.composer) {
      this.composer.dispose();
      this.composer = null;
    }
    if (this.composerRenderTarget) {
      this.composerRenderTarget.dispose();
      this.composerRenderTarget = null;
    }
    this.composerSamples = 0;
    this.renderer.info.autoReset = true;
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
    this.disposeComposer();
    this.renderer.shadowMap.needsUpdate = true;
    this.resize();
    for (const listener of this.contextRestoredListeners) {
      listener();
    }
  };
}
