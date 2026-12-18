// La identidad mostrada en la UI debe coincidir con la del paquete Android.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BUILD } from '../web/js/build-info.js';

test('build-info.js coincide con versionCode/versionName de build.gradle', () => {
  const g = readFileSync(new URL('../android/app/build.gradle', import.meta.url), 'utf8');
  const code = Number(/versionCode\s+(\d+)/.exec(g)?.[1]);
  const name = /versionName\s+"([^"]+)"/.exec(g)?.[1];
  assert.equal(BUILD.versionCode, code, 'versionCode de la UI == build.gradle');
  assert.equal(BUILD.versionName, name, 'versionName de la UI == build.gradle');
});

test('build.gradle exige assets/public sincronizado con web/ antes de compilar', () => {
  const g = readFileSync(new URL('../android/app/build.gradle', import.meta.url), 'utf8');
  assert.match(g, /verifyWebAssets/);
  assert.match(g, /preBuild\.dependsOn 'verifyWebAssets'/);
});
