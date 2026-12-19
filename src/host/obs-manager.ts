/**
 * Safe OBS setup and control for SideTone Camera FX.
 *
 * The manager only creates or reuses its own scene and Browser Source, never
 * changes the program scene, never removes scene items and never hides a
 * source. The camera stays live underneath the browser overlay.
 */
import type {
  ObsClientLike,
  ObsSetupOptions,
  ObsSetupResult,
  ObsStatus,
} from '../contracts.js';

export type ObsManagerOptions = {
  log?: (message: string) => void;
};

type InputInfo = { inputName: string; inputKind: string; inputSettings?: Record<string, unknown> };
type SceneInfo = { sceneName: string; sceneIndex?: number };
type SceneItem = {
  sourceName: string;
  sceneItemId: number;
  sceneItemIndex: number;
  sceneItemEnabled?: boolean;
  inputKind?: string;
};

const CAMERA_KINDS = new Set([
  'dshow_input',
  'dshow_input_video',
  'v4l2_input',
  'av_capture_input',
  'macos-avcapture',
  'macos-avcapture-new',
]);

function overlaySettings(options: Pick<ObsSetupOptions, 'overlayUrl' | 'width' | 'height'>): Record<string, unknown> {
  return {
    url: options.overlayUrl,
    width: options.width,
    height: options.height,
    fps_custom: true,
    fps: 60,
    shutdown: false,
    restart_when_active: false,
    reroute_audio: false,
  };
}

export class ObsManager {
  private state: ObsStatus = {
    status: 'disconnected',
    message: 'OBS is not connected.',
  };
  private readonly log: (message: string) => void;

  constructor(
    private readonly client: ObsClientLike,
    options: ObsManagerOptions = {},
  ) {
    this.log = options.log ?? (() => {});
    this.client.on('disconnected', () => {
      this.state = { status: 'disconnected', message: 'OBS closed the connection.' };
      this.log('[obs] disconnected');
    });
  }

  status(): ObsStatus {
    return { ...this.state };
  }

  async connect(url: string, password = ''): Promise<ObsStatus> {
    this.state = { status: 'connecting', message: 'Connecting to OBS…' };
    try {
      await this.client.connect(url, password);
      const version = await this.client.request<{
        obsWebSocketVersion?: string;
        obsVersion?: string;
      }>('GetVersion');
      let virtualCam: boolean | undefined;
      try {
        const cam = await this.client.request<{ outputActive?: boolean }>('GetVirtualCamStatus');
        virtualCam = cam.outputActive === true;
      } catch {
        /* status is extra; a connected client is enough */
      }
      this.state = {
        status: 'connected',
        message: 'Connected to OBS.',
        obsWebSocketVersion: version.obsWebSocketVersion,
        obsVersion: version.obsVersion,
        ...(virtualCam === undefined ? {} : { virtualCam }),
      };
      this.log(
        `[obs] connected: OBS ${version.obsVersion ?? '?'} (WebSocket ${version.obsWebSocketVersion ?? '?'})`,
      );
    } catch (error) {
      const message = (error as Error).message || 'Could not connect to OBS.';
      this.state = { status: 'error', message };
      this.log(`[obs] connect failed: ${message}`);
    }
    return this.status();
  }

  async getVersion(): Promise<{ obsWebSocketVersion?: string; obsVersion?: string }> {
    const version = await this.client.request<{
      obsWebSocketVersion?: string;
      obsVersion?: string;
    }>('GetVersion');
    this.state = {
      ...this.state,
      obsWebSocketVersion: version.obsWebSocketVersion ?? this.state.obsWebSocketVersion,
      obsVersion: version.obsVersion ?? this.state.obsVersion,
    };
    return version;
  }

  async getVirtualCamStatus(): Promise<boolean> {
    const result = await this.client.request<{ outputActive?: boolean }>('GetVirtualCamStatus');
    const active = result.outputActive === true;
    this.state = { ...this.state, virtualCam: active };
    return active;
  }

  async startVirtualCam(): Promise<void> {
    const active = await this.getVirtualCamStatus();
    if (active) return;
    await this.client.request('StartVirtualCam');
    this.state = { ...this.state, virtualCam: true };
    this.log('[obs] virtual camera started');
  }

  async stopVirtualCam(): Promise<void> {
    const active = await this.getVirtualCamStatus();
    if (!active) return;
    await this.client.request('StopVirtualCam');
    this.state = { ...this.state, virtualCam: false };
    this.log('[obs] virtual camera stopped');
  }

  async listInputs(): Promise<{ name: string; kind: string }[]> {
    const result = await this.client.request<{ inputs?: InputInfo[] }>('GetInputList');
    return (result.inputs ?? [])
      .filter((input) => typeof input?.inputName === 'string')
      .map((input) => ({
        name: input.inputName,
        kind: typeof input.inputKind === 'string' ? input.inputKind : '',
      }));
  }

  async findCameraCandidates(): Promise<{ name: string; kind: string }[]> {
    const inputs = await this.listInputs();
    return inputs.filter((input) => CAMERA_KINDS.has(input.kind));
  }

  /**
   * Creates or reuses the FX scene, one camera source and the warm Browser Source,
   * with the overlay above the camera. Safe to call on every reconnect.
   */
  async ensureSetup(options: ObsSetupOptions): Promise<ObsSetupResult> {
    const sceneName = options.scene.trim() || 'SideTone Camera FX';
    const overlayInputName = options.overlayInputName.trim() || 'SideTone Camera FX Overlay';

    const sceneList = await this.client.request<{ scenes?: SceneInfo[] }>('GetSceneList');
    let sceneCreated = false;
    if (!(sceneList.scenes ?? []).some((scene) => scene.sceneName === sceneName)) {
      await this.client.request('CreateScene', { sceneName });
      sceneCreated = true;
      this.log(`[obs] created scene "${sceneName}"`);
    }

    const inputs = (await this.client.request<{ inputs?: InputInfo[] }>('GetInputList')).inputs ?? [];
    const inputNames = new Set(inputs.map((input) => input.inputName));

    // Pick the configured camera when it exists, else the first camera-kind input,
    // else make one. The user's existing camera source is reused and never altered.
    let cameraSource = options.cameraSource.trim();
    if (!cameraSource || !inputNames.has(cameraSource)) {
      const candidate = inputs.find(
        (input) => input.inputName !== overlayInputName && CAMERA_KINDS.has(input.inputKind),
      );
      if (candidate) {
        cameraSource = candidate.inputName;
      } else {
        cameraSource = cameraSource || 'SideTone Camera';
        await this.client.request('CreateInput', {
          sceneName,
          inputName: cameraSource,
          inputKind: 'dshow_input',
          inputSettings: {},
          sceneItemEnabled: true,
        });
        inputNames.add(cameraSource);
        this.log(`[obs] created camera input "${cameraSource}"`);
      }
    }

    const cameraItemId = await this.ensureSceneItem(sceneName, cameraSource);

    // The overlay input: create once, then always refresh its URL/settings so a
    // new local token after a restart reaches OBS without recreating the source.
    let overlayCreated = false;
    if (!inputNames.has(overlayInputName)) {
      await this.client.request('CreateInput', {
        sceneName,
        inputName: overlayInputName,
        inputKind: 'browser_source',
        inputSettings: overlaySettings(options),
        sceneItemEnabled: true,
      });
      inputNames.add(overlayInputName);
      overlayCreated = true;
      this.log(`[obs] created browser source "${overlayInputName}"`);
    } else {
      await this.client.request('SetInputSettings', {
        inputName: overlayInputName,
        inputSettings: overlaySettings(options),
        overlay: true,
      });
    }

    const overlayItemId = await this.ensureSceneItem(sceneName, overlayInputName);

    // Camera at the bottom, overlay on top. Only this scene's own items are touched.
    const items = await this.sceneItems(sceneName);
    const cameraItem = items.find((item) => item.sourceName === cameraSource);
    const overlayItem = items.find((item) => item.sourceName === overlayInputName);
    if (cameraItem && cameraItem.sceneItemIndex !== 0) {
      await this.client.request('SetSceneItemIndex', {
        sceneName,
        sceneItemId: cameraItem.sceneItemId,
        sceneItemIndex: 0,
      });
    }
    if (overlayItem) {
      const current = await this.sceneItems(sceneName);
      const topIndex = Math.max(0, current.length - 1);
      const now = current.find((item) => item.sourceName === overlayInputName);
      if (now && now.sceneItemIndex !== topIndex) {
        await this.client.request('SetSceneItemIndex', {
          sceneName,
          sceneItemId: now.sceneItemId,
          sceneItemIndex: topIndex,
        });
      }
    }

    const finalItems = await this.sceneItems(sceneName);
    const finalCamera = finalItems.find((item) => item.sourceName === cameraSource);
    const finalOverlay = finalItems.find((item) => item.sourceName === overlayInputName);
    this.log(
      `[obs] setup ready: scene "${sceneName}" (${sceneCreated ? 'new' : 'existing'}), ` +
        `camera "${cameraSource}", overlay "${overlayInputName}" (${overlayCreated ? 'new' : 'existing'})`,
    );
    return {
      sceneName,
      sceneCreated,
      cameraSource,
      cameraItemId: finalCamera?.sceneItemId ?? cameraItemId,
      overlayInputName,
      overlayCreated,
      overlayItemId: finalOverlay?.sceneItemId ?? overlayItemId,
    };
  }

  async ensureBrowserSource(inputName: string, url: string, width: number, height: number): Promise<void> {
    await this.client.request('SetInputSettings', {
      inputName,
      inputSettings: overlaySettings({ overlayUrl: url, width, height }),
      overlay: true,
    });
  }

  async captureSourceScreenshot(sourceName: string, width = 1280): Promise<string> {
    const source = sourceName.trim();
    if (!source) throw new Error('No camera source is selected.');
    const result = await this.client.request<{ imageData?: string }>('GetSourceScreenshot', {
      sourceName: source,
      imageFormat: 'jpeg',
      imageWidth: width,
      imageCompressionQuality: 85,
    });
    const data = typeof result.imageData === 'string' ? result.imageData : '';
    if (!data || !data.startsWith('data:image/')) {
      throw new Error('OBS returned an empty camera screenshot.');
    }
    return data;
  }

  async refreshBrowserSource(inputName: string): Promise<void> {
    await this.client.request('PressInputPropertiesButton', {
      inputName,
      propertyName: 'refreshnocache',
    });
  }

  async disconnect(): Promise<void> {
    this.client.disconnect();
    this.state = { status: 'disconnected', message: 'OBS is not connected.' };
  }

  private async ensureSceneItem(sceneName: string, sourceName: string): Promise<number> {
    const items = await this.sceneItems(sceneName);
    const existing = items.find((item) => item.sourceName === sourceName);
    if (existing) return existing.sceneItemId;

    const created = await this.client.request<{ sceneItemId?: number }>('CreateSceneItem', {
      sceneName,
      sourceName,
      sceneItemEnabled: true,
    });
    if (typeof created.sceneItemId === 'number') return created.sceneItemId;
    try {
      const id = await this.client.request<{ sceneItemId?: number }>('GetSceneItemId', {
        sceneName,
        sourceName,
      });
      if (typeof id.sceneItemId === 'number') return id.sceneItemId;
    } catch {
      /* fall through to a fresh list */
    }
    const fresh = await this.sceneItems(sceneName);
    const item = fresh.find((entry) => entry.sourceName === sourceName);
    if (!item) throw new Error(`OBS did not place "${sourceName}" in scene "${sceneName}".`);
    return item.sceneItemId;
  }

  private async sceneItems(sceneName: string): Promise<SceneItem[]> {
    const result = await this.client.request<{ sceneItems?: SceneItem[] }>('GetSceneItemList', {
      sceneName,
    });
    return [...(result.sceneItems ?? [])].sort((a, b) => a.sceneItemIndex - b.sceneItemIndex);
  }
}

export { CAMERA_KINDS };
