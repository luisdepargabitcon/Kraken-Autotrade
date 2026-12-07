import { defineConfig } from 'vitest/config';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const root = path.resolve(__dirname, '../../..');
const isolatedDir = path.resolve(__dirname, '../test-env');
const isolatedModules = path.join(isolatedDir, 'node_modules');
const ref = process.env.TANGO_WEB_BASELINE_REF;
if (ref && !/^[a-f0-9]{40}$/.test(ref)) throw new Error('Baseline must be an immutable full commit SHA');
const baselineFiles = ['SalidasTab', 'AvanzadoTab', 'EntradasTab', 'EjecucionTab'].map(name => `client/src/components/idca/${name}.tsx`);
export default defineConfig({
  plugins: ref ? [{ name: 'tango-source-baseline', enforce: 'pre', load(id) {
    const file = baselineFiles.find(file => id.replaceAll('\\', '/').endsWith(`/${file}`));
    if (file) return execFileSync('git', ['show', `${ref}:${file}`], { cwd: root, encoding: 'utf8' });
  } }] : [],
  resolve: {
    alias: {
      '@': path.join(root, 'client/src'),
      '@shared': path.join(root, 'shared'),
      '@testing-library/react': path.join(isolatedModules, '@testing-library/react'),
      '@testing-library/dom': path.join(isolatedModules, '@testing-library/dom'),
      'vitest': path.join(isolatedModules, 'vitest'),
      'jsdom': path.join(isolatedModules, 'jsdom'),
      'embedded-postgres': path.join(isolatedModules, 'embedded-postgres'),
    },
    modules: ['node_modules'],
  },
  esbuild: { jsx: 'automatic' },
  test: {
    root,
    include: ['AUDITORIAS/TANGO_7457906744/harness/*.test.tsx'],
    environment: 'jsdom',
    setupFiles: ['AUDITORIAS/TANGO_7457906744/network-guard.ts', 'AUDITORIAS/TANGO_7457906744/harness/setup.ts'],
    testTimeout: 15000,
    sequence: { concurrent: false },
  },
});
