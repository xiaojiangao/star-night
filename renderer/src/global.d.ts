export {};

interface StartNightBridge {
  isDesktop: true;
  platform: string;
  getInfo(): Promise<{
    appVersion: string;
    electronVersion: string;
    chromeVersion: string;
    nodeVersion: string;
    platform: string;
  }>;
  chooseFolder(): Promise<{ canceled: boolean; path: string | null }>;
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
