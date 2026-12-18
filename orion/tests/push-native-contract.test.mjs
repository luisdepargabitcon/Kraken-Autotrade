// Contrato nativo Android/FCM de ORIÓN — adaptador y canales, sin credenciales.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

globalThis.location = { search: '', protocol: 'https:', href: 'https://test/' };
globalThis.localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};
globalThis.document = {
  createElement: () => ({ style: {}, append: () => {}, textContent: '', disabled: false, focus: () => {}, addEventListener: () => {} }),
  body: { append: () => {} },
  addEventListener: () => {},
};
// El módulo se importa como web (sin Capacitor) para no disparar el arranque
// seguro nativo; la plataforma se activa en cada test antes de llamar.
globalThis.window = {};

test('permiso Android 13+ usa el adaptador nativo, no Notification web', async () => {
  const calls = [];
  const { ensurePushPermission } = await import('../web/js/notifications.js?native-permission');
  window.Capacitor = {
    isNativePlatform: () => true,
    getPlatform: () => 'android',
    Plugins: {
      PushNotifications: {
        checkPermissions: async () => { calls.push('check'); return { receive: 'prompt' }; },
        requestPermissions: async () => { calls.push('request'); return { receive: 'granted' }; },
      },
    },
  };
  assert.equal(await ensurePushPermission(), 'granted');
  assert.deepEqual(calls, ['check', 'request']);
});

test('se crean los cuatro canales privados obligatorios', async () => {
  const channels = [];
  const { configureNativeChannels } = await import('../web/js/notifications.js?native-channels');
  await configureNativeChannels({ createChannel: async c => channels.push(c) });
  assert.deepEqual(channels.map(c => c.id), ['orion-apertura', 'orion-cierre', 'orion-oportunidad', 'orion-fiscal']);
  assert.ok(channels.every(c => c.visibility === 0), 'texto genérico/privado en bloqueo');
});

test('manifiesto y dependencia declaran FCM sin material sensible', () => {
  const root = path.resolve(process.cwd());
  const manifest = fs.readFileSync(path.join(root, 'android/app/src/main/AndroidManifest.xml'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.match(manifest, /POST_NOTIFICATIONS/);
  assert.match(manifest, /MessagingService/);
  assert.equal(pkg.dependencies['@capacitor/push-notifications'], '^6.0.3');
  assert.equal(fs.existsSync(path.join(root, 'android/app/google-services.json')), false, 'la configuración real queda fuera del repositorio');
});
