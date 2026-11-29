export interface WordCard {
  id: string;
  word: string;
  category: string;
}

export interface GameState {
  status: 'menu' | 'playing' | 'paused' | 'result';
  score: number;
  currentIndex: number;
  timeRemaining: number;
  correctCount: number;
  skipCount: number;
}

export interface TouchEvent {
  type: 'click' | 'doubleClick' | 'scrollTop' | 'scrollBottom' | 'longPress';
}

export interface AudioEvent {
  transcript: string;
  isFinal: boolean;
  audioData?: string;
}

export interface EvenHubBridge {
  onTouchEvent: (cb: (e: TouchEvent) => void) => void;
  onAudioEvent: (cb: (e: AudioEvent) => void) => void;
  startAudioCapture: () => Promise<void>;
  stopAudioCapture: () => Promise<void>;
  setDisplayText: (text: string, align?: 'left' | 'center' | 'right') => void;
  setDisplaySubtitle: (text: string) => void;
  vibrate: (pattern: number[]) => void;
  shutDownPageContainer?: (exitMode?: number) => Promise<boolean>;
  getLocalStorage?: (key: string) => Promise<string | null | undefined>;
  setLocalStorage?: (key: string, value: string) => Promise<boolean | void>;
}
