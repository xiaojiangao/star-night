export interface StartNightAppInfo {
  name: 'StartNight';
  appVersion: string;
  electronVersion: string;
  chromeVersion: string;
  nodeVersion: string;
  platform: NodeJS.Platform;
  isDesktop: true;
}

export interface ChooseFolderResult {
  canceled: boolean;
  path: string | null;
}

export interface StartNightBridge {
  isDesktop: true;
  platform: NodeJS.Platform;
  getInfo(): Promise<StartNightAppInfo>;
  chooseFolder(): Promise<ChooseFolderResult>;
  minimize(): Promise<boolean>;
  toggleMaximize(): Promise<boolean>;
  close(): Promise<boolean>;
  onMenuAction(handler: (action: string) => void): () => void;
}

declare global {
  interface Window {
    startnight?: StartNightBridge;
  }
}
