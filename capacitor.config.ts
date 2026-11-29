import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.ladlibeauty.orbiterp',
  appName: 'Orbit ERP',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
};

export default config;
