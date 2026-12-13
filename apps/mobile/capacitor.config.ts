import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'id.astastore.astamesh',
  appName: 'AstaMesh',
  webDir: 'www',
  backgroundColor: '#00435c',
  android: {
    allowMixedContent: false,
  },
};

export default config;
