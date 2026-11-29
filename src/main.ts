import {
  AudioInputSource,
  CreateStartUpPageContainer,
  OsEventTypeList,
  RebuildPageContainer,
  StartUpPageCreateResult,
  TextContainerProperty,
  waitForEvenAppBridge,
} from '@evenrealities/even_hub_sdk';
import { TelegramIntegrationApp } from './App';
import type { ConnectionStatusInfo } from './App';
import { backendFetch, configureHeadsUp, getBackendUrl } from './backend';
import { TelegramClient } from './telegramClient';
import { EvenHubBridge, TouchEvent, AudioEvent } from './types';
import { normalizeEvenHubTouchEvent } from './evenhubEvents';

class EvenHubSDKBridge implements EvenHubBridge {
  private touchCallbacks: Set<(e: TouchEvent) => void> = new Set();
  private audioCallbacks: Set<(e: AudioEvent) => void> = new Set();
  private bridge: any = null;
  private sttProvider: any = null;
  private audioChunks: number[] = [];
  private silenceThreshold = 200;
  private silenceFrames = 0;
  private maxSilenceFrames = 30;
  private minAudioFrames = 10;

  async init(sttProvider: any): Promise<void> {
    this.sttProvider = sttProvider;
    this.bridge = await waitForEvenAppBridge();

    const textObjects = [
      new TextContainerProperty({
        xPosition: 0,
        yPosition: 0,
        width: 576,
        height: 144,
        containerID: 1,
        containerName: 'main-text',
        content: 'TELEGRAM G2',
        textColor: 4,
        isEventCapture: 1,
      }),
      new TextContainerProperty({
        xPosition: 0,
        yPosition: 144,
        width: 576,
        height: 144,
        containerID: 2,
        containerName: 'sub-text',
        content: 'Click to start',
        textColor: 2,
        isEventCapture: 0,
      }),
    ];
    const startup = new CreateStartUpPageContainer({
      containerTotalNum: 2,
      textObject: textObjects,
    });

    const result = await this.bridge.createStartUpPageContainer(startup);
    if (result === StartUpPageCreateResult.invalid) {
      // EvenHub's create call is one-shot. After Vite HMR, the simulator may
      // still own the page from the previous module instance. In that case,
      // rebuild the existing page instead of attempting a second create.
      const rebuilt = await this.bridge.rebuildPageContainer(
        new RebuildPageContainer({ containerTotalNum: 2, textObject: textObjects }),
      );
      if (!rebuilt) {
        throw new Error('EvenHub page creation returned invalid and rebuildPageContainer also failed. Fully restart the simulator, then retry.');
      }
      console.warn('EvenHub startup page already existed; recovered with rebuildPageContainer.');
    } else if (result !== StartUpPageCreateResult.success) {
      throw new Error(`Failed to create startup page: result ${result}`);
    }

    // Audio capture begins only when the user chooses to dictate a reply.
    this.bridge.onEvenHubEvent((event: any) => {
      // EvenHub sends single-click as an envelope with eventType omitted
      // because CLICK_EVENT is protobuf zero. Scrolls can arrive on textEvent.
      const touchType = normalizeEvenHubTouchEvent(event, OsEventTypeList);
      if (touchType) {
        this.touchCallbacks.forEach((cb) => cb({ type: touchType }));
      }
      if (event.audioEvent) {
        this.handleAudioEvent(event.audioEvent);
      }
    });
  }

  private handleAudioEvent(audioEvent: any): void {
    const pcm = audioEvent.audioPcm;
    if (!pcm || pcm.length === 0) return;

    const pcmArray = Array.isArray(pcm) ? pcm : Array.from(pcm);

    let hasSpeech = false;
    for (let i = 0; i < pcmArray.length; i += 2) {
      const sample = (pcmArray[i] | (pcmArray[i + 1] << 8)) >> 0;
      if (Math.abs(sample) > this.silenceThreshold) {
        hasSpeech = true;
        break;
      }
    }

    if (hasSpeech) {
      this.silenceFrames = 0;
      this.audioChunks.push(...pcmArray);
    } else {
      this.silenceFrames++;
      if (this.silenceFrames >= this.maxSilenceFrames && this.audioChunks.length >= this.minAudioFrames * 2) {
        this.flushAudio();
      }
    }
  }

  private flushAudio(): void {
    if (this.audioChunks.length === 0) return;

    const pcmData = new Uint8Array(this.audioChunks);
    const wav = this.pcmToWav(pcmData, 16000, 1);
    const base64 = this.arrayBufferToBase64(wav);

    this.audioCallbacks.forEach((cb) => {
      cb({ transcript: base64, isFinal: true, audioData: base64 });
    });

    this.audioChunks = [];
  }

  private pcmToWav(pcm: Uint8Array, sampleRate: number, channels: number): Uint8Array {
    const dataLength = pcm.length;
    const headerSize = 44;
    const wav = new Uint8Array(headerSize + dataLength);

    const view = new DataView(wav.buffer);
    const writeString = (offset: number, str: string) => {
      for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    };

    writeString(0, 'RIFF');
    view.setUint32(4, 36 + dataLength, true);
    writeString(8, 'WAVE');
    writeString(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * channels * 2, true);
    view.setUint16(32, channels * 2, true);
    view.setUint16(34, 16, true);
    writeString(36, 'data');
    view.setUint32(40, dataLength, true);

    for (let i = 0; i < dataLength; i++) {
      wav[headerSize + i] = pcm[i];
    }

    return wav;
  }

  private arrayBufferToBase64(buffer: Uint8Array | ArrayBuffer): string {
    let binary = '';
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  }

  onTouchEvent(cb: (e: TouchEvent) => void): void {
    this.touchCallbacks.add(cb);
  }

  onAudioEvent(cb: (e: AudioEvent) => void): void {
    this.audioCallbacks.add(cb);
  }

  async startAudioCapture(): Promise<void> {
    if (this.bridge) {
      await this.bridge.audioControl(true, AudioInputSource.Glasses);
    }
  }

  async stopAudioCapture(): Promise<void> {
    this.flushAudio();
    if (this.bridge) {
      await this.bridge.audioControl(false);
    }
  }

  async getLocalStorage(key: string): Promise<string | null> {
    if (!this.bridge) return null;
    return this.bridge.getLocalStorage(key);
  }

  async setLocalStorage(key: string, value: string): Promise<boolean> {
    if (!this.bridge) return false;
    return this.bridge.setLocalStorage(key, value);
  }

  setDisplayText(text: string, align: 'left' | 'center' | 'right' = 'center'): void {
    if (!this.bridge) return;
    this.bridge.textContainerUpgrade({
      containerID: 1,
      containerName: 'main-text',
      content: text,
      textColor: 4,
    }).catch((err: unknown) => {
      console.error('EvenHub main text update failed:', err instanceof Error ? `${err.name}: ${err.message}` : String(err));
    });
  }

  setDisplaySubtitle(text: string): void {
    if (!this.bridge) return;
    this.bridge.textContainerUpgrade({
      containerID: 2,
      containerName: 'sub-text',
      content: text,
      textColor: 2,
    }).catch((err: unknown) => {
      console.error('EvenHub subtitle update failed:', err instanceof Error ? `${err.name}: ${err.message}` : String(err));
    });
  }

  vibrate(pattern: number[]): void {
    if (!this.bridge) return;
    this.bridge.callEvenApp('vibrate', { pattern }).catch(() => {});
  }

  async shutDownPageContainer(exitMode: number = 1): Promise<boolean> {
    if (!this.bridge) return false;
    try {
      return await this.bridge.shutDownPageContainer(exitMode);
    } catch {
      return false;
    }
  }

  getSTTProvider(): any {
    return this.sttProvider;
  }
}

class BrowserMockBridge implements EvenHubBridge {
  private touchCallbacks: Set<(e: TouchEvent) => void> = new Set();
  private audioCallbacks: Set<(e: AudioEvent) => void> = new Set();
  private sttProvider: any = null;

  onTouchEvent(cb: (e: TouchEvent) => void): void {
    this.touchCallbacks.add(cb);
  }

  onAudioEvent(cb: (e: AudioEvent) => void): void {
    this.audioCallbacks.add(cb);
  }

  async startAudioCapture(): Promise<void> {}
  async stopAudioCapture(): Promise<void> {}
  setDisplayText(text: string): void {
    const el = document.getElementById('main-text');
    if (el) el.textContent = text;
  }
  setDisplaySubtitle(text: string): void {
    const el = document.getElementById('sub-text');
    if (el) el.textContent = text;
  }
  async getLocalStorage(key: string): Promise<string | null> {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }
  async setLocalStorage(key: string, value: string): Promise<boolean> {
    try {
      window.localStorage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  }
  vibrate(): void {}

  async shutDownPageContainer(_exitMode: number = 1): Promise<boolean> {
    console.log('BrowserMock: shutDownPageContainer called');
    return true;
  }

  simulateClick(): void {
    this.touchCallbacks.forEach((cb) => cb({ type: 'click' }));
  }
  simulateDoubleClick(): void {
    this.touchCallbacks.forEach((cb) => cb({ type: 'doubleClick' }));
  }
  simulateLongPress(): void {
    this.touchCallbacks.forEach((cb) => cb({ type: 'longPress' }));
  }

  setSTTProvider(provider: any): void {
    this.sttProvider = provider;
  }

  getSTTProvider(): any {
    return this.sttProvider;
  }
}

class BackendSTTProvider {
  async transcribe(audioBase64: string): Promise<string | null> {
    try {
      const response = await backendFetch('/api/groq/transcribe', {
        method: 'POST',
        body: JSON.stringify({ audio: audioBase64 }),
      });

      if (!response.ok) {
        console.error('Backend STT error:', response.status);
        return null;
      }

      const text = await response.text();
      return text.trim() || null;
    } catch (err) {
      console.error('Backend STT failed:', err);
      return null;
    }
  }
}

async function main(): Promise<void> {
  const connectionUI = setupConnectionControls();
  const sttProvider = new BackendSTTProvider();
  const sttEnabled = true;

  const telegramClient = new TelegramClient(backendFetch);

  let bridge: EvenHubBridge;
  let browserBridge: BrowserMockBridge | null = null;

  try {
    const sdkBridge = new EvenHubSDKBridge();
    await sdkBridge.init(sttProvider);
    bridge = sdkBridge;
  } catch (err) {
    console.error('EvenHub SDK bridge initialization failed; using browser-only fallback:', err);
    const subtitle = document.getElementById('sub-text');
    if (subtitle) {
      subtitle.textContent = `EvenHub bridge unavailable: ${err instanceof Error ? err.message : String(err)}`;
    }
    browserBridge = new BrowserMockBridge();
    browserBridge.setSTTProvider(sttProvider);
    bridge = browserBridge;
  }

  const app = new TelegramIntegrationApp(bridge, sttEnabled, telegramClient, sttProvider);
  connectionUI.setOnConnect(() => {
    void app.pollNow();
  });
  app.setStatusListener((info) => connectionUI.updateStatus(info));
  if (browserBridge && typeof document !== 'undefined') setupBrowserControls(browserBridge, app);
  await app.init();
}

interface ConnectionControlsController {
  setOnConnect: (cb: () => void) => void;
  updateStatus: (info: ConnectionStatusInfo) => void;
}

function setupConnectionControls(): ConnectionControlsController {
  let onConnect: (() => void) | null = null;
  let submitted = false;

  if (typeof document === 'undefined') {
    return {
      setOnConnect: (cb) => { onConnect = cb; },
      updateStatus: () => {},
    };
  }

  const form = document.createElement('form');
  form.id = 'connection-setup';
  form.style.cssText = 'max-width:576px;margin:12px auto 24px;padding:12px;border:1px solid #007700;color:#7fff7f;font:14px monospace;display:flex;flex-direction:column;gap:8px;';

  const description = document.createElement('div');
  description.textContent = 'CONEXIÓN SEGURA — Telegram G2';
  form.appendChild(description);

  const urlLabel = document.createElement('label');
  urlLabel.textContent = 'URL del backend (HTTPS en producción)';
  const urlInput = document.createElement('input');
  urlInput.type = 'url';
  urlInput.value = getBackendUrl();
  urlInput.required = true;
  urlInput.autocomplete = 'off';
  urlInput.style.cssText = 'width:100%;padding:7px;background:#111;color:#afffaf;border:1px solid #007700;';
  urlLabel.appendChild(urlInput);
  form.appendChild(urlLabel);

  const tokenLabel = document.createElement('label');
  tokenLabel.textContent = 'BACKEND_ACCESS_TOKEN (no es el token de Telegram)';
  const tokenInput = document.createElement('input');
  tokenInput.type = 'password';
  tokenInput.required = true;
  tokenInput.minLength = 16;
  tokenInput.autocomplete = 'off';
  tokenInput.placeholder = 'Introduce el acceso privado al backend';
  tokenInput.style.cssText = urlInput.style.cssText;
  tokenLabel.appendChild(tokenInput);
  form.appendChild(tokenLabel);

  const status = document.createElement('div');
  status.setAttribute('role', 'status');
  status.textContent = 'Nunca introduzcas aquí el token del bot Telegram ni la clave de Groq.';

  const connect = document.createElement('button');
  connect.type = 'submit';
  connect.textContent = 'Conectar';
  connect.style.cssText = 'padding:8px;background:#003300;color:#baffba;border:1px solid #0a0;cursor:pointer;';
  form.append(connect, status);

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    try {
      const parsed = new URL(urlInput.value.trim());
      const local = ['localhost', '127.0.0.1'].includes(parsed.hostname);
      if (parsed.protocol !== 'https:' && !(local && parsed.protocol === 'http:')) {
        throw new Error('Usa HTTPS, salvo para pruebas locales.');
      }
      if (parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') {
        throw new Error('Introduce solo el origen, sin rutas ni credenciales.');
      }
      if (tokenInput.value.trim().length < 16) {
        throw new Error('El acceso privado necesita al menos 16 caracteres.');
      }
      configureHeadsUp({ backendUrl: parsed.origin, accessToken: tokenInput.value.trim() });
      tokenInput.value = '';
      submitted = true;
      status.textContent = 'Conexión configurada para esta sesión. Comprobando mensajes…';
      onConnect?.();
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Configuración no válida';
    }
  });

  document.body.appendChild(form);

  return {
    setOnConnect: (cb) => { onConnect = cb; },
    updateStatus: (info) => {
      if (info.ok) {
        status.textContent = info.pendingCount > 0
          ? `Conectado · ${info.pendingCount} mensaje(s) pendiente(s) en G2.`
          : 'Conectado · Escuchando mensajes de Telegram…';
      } else if (submitted) {
        const detail = info.error ? ` (${info.error})` : '';
        status.textContent = `Error al sincronizar con backend${detail}`;
      }
    },
  };
}

function setupBrowserControls(bridge: BrowserMockBridge, app: TelegramIntegrationApp): void {
  const container = document.getElementById('app');
  if (!container) return;

  const controls = document.createElement('div');
  controls.style.cssText = 'position:absolute;bottom:20px;left:50%;transform:translateX(-50%);display:flex;gap:12px;';

  const btn = (label: string, handler: () => void) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'padding:8px 16px;font-family:monospace;background:#004400;color:#00ff00;border:1px solid #00aa00;cursor:pointer;';
    b.onclick = handler;
    return b;
  };

  controls.appendChild(btn('Click (Next/Confirm)', () => bridge.simulateClick()));
  controls.appendChild(btn('Double Click (Skip/Discard)', () => bridge.simulateDoubleClick()));
  controls.appendChild(btn('Long Press (Reply/Cancel)', () => bridge.simulateLongPress()));
  container.appendChild(controls);

  const replyArea = document.createElement('div');
  replyArea.style.cssText = 'display:flex;gap:8px;max-width:576px;margin:10px auto;';
  const typedReply = document.createElement('input');
  typedReply.placeholder = 'Respuesta de prueba sin micrófono/Groq';
  typedReply.setAttribute('aria-label', 'Respuesta escrita de prueba');
  typedReply.style.cssText = 'flex:1;min-width:150px;padding:7px;background:#111;color:#baffba;border:1px solid #007700';
  const prepareButton = btn('Preparar respuesta', () => { void app.setReplyText(typedReply.value); });
  replyArea.append(typedReply, prepareButton);
  document.body.appendChild(replyArea);
}

main().catch((err) => {
  console.error('Failed to initialize Telegram G2:', err);
});
