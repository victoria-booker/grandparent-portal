import vue from '@vitejs/plugin-vue';
import { defineConfig, loadEnv } from 'vite';
import { photoApi } from './server/photos.mjs';
import { whatsappConfig } from './server/send-to-phone.mjs';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'BOOKERS_');
  const photos = photoApi(env.BOOKERS_PHOTO_DB || '.bookers/photos.sqlite', {
    whatsapp: whatsappConfig(env),
    https: env.BOOKERS_HTTPS === '1', geocoderUrl: env.BOOKERS_GEOCODER_URL,
    tileUrl: env.BOOKERS_MAP_TILES, tileAttribution: env.BOOKERS_MAP_ATTRIBUTION,
  });
  return {
    base: env.BOOKERS_BASE_PATH ? env.BOOKERS_BASE_PATH + '/' : '/',
    preview: { cors: false },
    server: { cors: false, fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.bookers/**'] } },
    plugins: [
      vue(),
      {
        name: 'bookers-photo-api',
        configureServer(server) { server.middlewares.use(photos); },
        configurePreviewServer(server) { server.middlewares.use(photos); },
      },
    ],
  };
});
