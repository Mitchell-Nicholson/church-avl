# How broadcast/vendor was made

In an empty folder: `npm i atem-connection@3.11.1 onnxruntime-web@1.31.1 esbuild`, copy `tools/build-vendor.mjs` there and run it with the vendor folder as its argument.

- `atem.cjs`: atem-connection (MIT), bundled. Its worker thread is replaced by a direct call, and its multiviewer label drawing (a native module) is left out because this app doesn't use it.
- `ort.mjs`, `ort-wasm-simd-threaded.mjs`: onnxruntime-web (MIT). Its large .wasm file is downloaded on first start; see `broadcast/parts.js`.
