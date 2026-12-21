// Run the upstream AxonASP playground VM directly in workerd, independent of the forum port.
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { statSync } from 'node:fs';
import assert from 'node:assert/strict';

const mf = new Miniflare(convertV4MiniflareOptions({
  compatibilityDate: '2026-04-01',
  modules: [
    { type: 'ESModule', path: 'probe.js', contents: `
      import './.build/wasm_exec.js';
      import wasm from './.build/stock.wasm';
      let instance;
      export default {
        async fetch() {
          if (!instance) {
            const go = new Go();
            instance = new WebAssembly.Instance(wasm, go.importObject);
            go.run(instance);
          }
          const output = await AxonASP.execute('<% Response.Write "LeadBBS " & (6 * 7) %>');
          return Response.json({output, bytes: instance.exports.mem.buffer.byteLength});
        }
      }` },
    { type: 'ESModule', path: '.build/wasm_exec.js' },
    { type: 'CompiledWasm', path: '.build/stock.wasm' }
  ]
}));
try {
  await mf.ready;
  console.log('Wasm bytes:', statSync('.build/stock.wasm').size);
  for (const phase of ['cold','warm']) {
    const start = performance.now();
    const response = await mf.dispatchFetch('http://localhost/');
    const text = await response.text();
    assert.ok(response.ok, text);
    const data = JSON.parse(text);
    assert.equal(data.output, 'LeadBBS 42');
    console.log(phase, data, 'round trip ms', (performance.now() - start).toFixed(1));
  }
} finally {
  await mf.dispose();
}
