import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({ plugins: [react()], test: { environment: 'jsdom', setupFiles: ['./tests/setup-language.ts'], include: ['tests/task-*.test.ts'] } });
