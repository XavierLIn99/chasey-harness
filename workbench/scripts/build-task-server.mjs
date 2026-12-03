import { build } from 'esbuild';
await build({ entryPoints: ['task-server/server.ts'], outfile: 'task-dist/server.mjs', bundle: true, platform: 'node', target: 'node22', format: 'esm', packages: 'external', sourcemap: true });
