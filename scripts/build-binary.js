#!/usr/bin/env node
/**
 * 把 scraper.js（含 result 委托的 results.js）打包成单文件可执行程序 (Node SEA)
 * 跨平台：在 linux 上产出 boss-scraper，在 windows 上产出 boss-scraper.exe
 *
 * 用法: node scripts/build-binary.js [输出目录，默认 dist]
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, process.argv[2] || 'dist');
const BUNDLE = path.join(OUT_DIR, 'bundle.js');
const SEA_CONFIG = path.join(OUT_DIR, 'sea-config.json');
const BLOB = path.join(OUT_DIR, 'sea-prep.blob');
const isWin = process.platform === 'win32';
const BINARY = path.join(OUT_DIR, isWin ? 'boss-scraper.exe' : 'boss-scraper');

fs.mkdirSync(OUT_DIR, { recursive: true });

console.log('[1/4] 打包依赖 (esbuild)...');
execFileSync(require.resolve('esbuild/bin/esbuild'), [
  path.join(ROOT, 'scripts', 'scraper.js'),
  '--bundle', '--platform=node', '--target=node22',
  `--outfile=${BUNDLE}`,
], { stdio: 'inherit' });

console.log('[2/4] 生成 SEA blob...');
fs.writeFileSync(SEA_CONFIG, JSON.stringify({
  main: BUNDLE, output: BLOB, disableExperimentalSEAWarning: true,
}));
execFileSync(process.execPath, ['--experimental-sea-config', SEA_CONFIG], { stdio: 'inherit' });

console.log('[3/4] 复制 node 可执行文件...');
fs.copyFileSync(process.execPath, BINARY);
if (!isWin) fs.chmodSync(BINARY, 0o755);

console.log('[4/4] 注入 blob (postject)...');
execFileSync(process.execPath, [
  require.resolve('postject/dist/cli.js'),
  BINARY, 'NODE_SEA_BLOB', BLOB,
  '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
], { stdio: 'inherit' });

console.log(`\n✅ 完成: ${BINARY}`);
