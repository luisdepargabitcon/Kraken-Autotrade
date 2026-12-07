import { defineConfig, mergeConfig } from 'vitest/config';
import base from '../../vitest.config';

export default mergeConfig(base, defineConfig({
  test: {
    setupFiles: ['./AUDITORIAS/TANGO_7457906744/network-guard.ts'],
    maxWorkers: 2,
  },
}));
