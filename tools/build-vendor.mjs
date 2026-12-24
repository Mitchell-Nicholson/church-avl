import { build } from 'esbuild';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2];
const stubs = {
  name: 'stubs',
  setup(b) {
    b.onResolve({ filter: /^(threadedclass|@julusian\/freetype2)$/ }, (a) => ({ path: a.path, namespace: 'stub' }));
    b.onLoad({ filter: /threadedclass/, namespace: 'stub' }, () => ({ resolveDir: process.cwd(), contents: `
      const { AtemSocketChild } = require('./node_modules/atem-connection/dist/lib/atemSocketChild.js');
      exports.threadedClass = async (_path, _name, args) => new AtemSocketChild(...args);
      exports.ThreadedClassManager = { destroy: async () => {}, onEvent: () => {} };` }));
    b.onLoad({ filter: /freetype2/, namespace: 'stub' }, () => ({ contents: 'module.exports = {};' }));
  },
};
await build({ stdin: { contents: "const a = require('atem-connection'); module.exports = { Atem: a.Atem, listVisibleInputs: a.listVisibleInputs };", resolveDir: process.cwd() }, bundle: true, platform: 'node', format: 'cjs', target: 'node20', minify: true, legalComments: 'inline', plugins: [stubs], outfile: join(out, 'atem.cjs') });
await build({ entryPoints: ['node_modules/onnxruntime-web/dist/ort.node.min.mjs'], bundle: true, platform: 'node', format: 'esm', target: 'node20', minify: true, legalComments: 'inline', external: ['*.wasm', './ort-wasm-simd-threaded.mjs'], outfile: join(out, 'ort.mjs') });
copyFileSync('node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs', join(out, 'ort-wasm-simd-threaded.mjs'));
writeFileSync(join(out, 'LICENSES.txt'), `atem-connection\n\n${readFileSync('node_modules/atem-connection/LICENSE', 'utf8')}\n\nonnxruntime-web\n\nMIT License\n\nCopyright (c) Microsoft Corporation\n\nPermission is granted under the MIT License terms above.\n`);
