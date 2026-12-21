// From cloudflare/ after building, run node fs/test.mjs for SQLite alone.
// Use node fs/test.mjs --r2 to also check the optional local R2 mirror.
import assert from 'node:assert/strict';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const mirror = process.argv.includes('--r2');

const script = `<%
Dim fso, stream, target
Set fso = Server.CreateObject("Scripting.FileSystemObject")
target = Server.MapPath("images/upload/note.txt")
Set stream = Server.CreateObject("ADODB.Stream")
stream.Type = 2
stream.Charset = "UTF-8"
stream.Open
stream.WriteText "论坛"
stream.SaveToFile target, 2
stream.Close
Response.Write fso.FileExists(target)
fso.DeleteFile Server.MapPath("temp/old.txt")
Dim binary, offset
Set binary = Server.CreateObject("ADODB.Stream")
binary.Type = 1
binary.Open
binary.Write Request.BinaryRead(Request.TotalBytes)
binary.Position = 0
Dim record
record = binary.Read(-1)
offset = InStrB(1, record, "marker")
Response.Write "|" & offset & "|" & InStrB(offset + 1, record, "marker")
binary.SaveToFile Server.MapPath("temp/binary.dat"), 2
binary.Close
%>`;

const mf = new Miniflare(convertV4MiniflareOptions({
  compatibilityDate: '2026-04-01',
  durableObjects: { TEST: { className: 'Test', useSQLite: true } },
  r2Buckets: mirror ? ['UPLOADS'] : [],
  modules: [
    { type: 'ESModule', path: 'test.js', contents: `
      import './.build/wasm_exec.js';
      import wasm from './.build/forum.wasm';
      import { installFS } from './fs/index.js';
      export default {
        fetch(req, env) { return env.TEST.getByName('forum').fetch(req) }
      }
      export class Test {
        constructor({storage}, {UPLOADS}) {
          this.storage = storage;
          this.bucket = UPLOADS;
        }
        async fetch(req) {
          const input = new Map([
            ['/www/test.asp', new TextEncoder().encode(${JSON.stringify(script)})],
            ['/www/Temp/Old.txt', new Uint8Array([1])],
          ]);
          const mount = () => installFS(input, this.storage, this.bucket);
          const vfs = mount();
          const go = new Go();
          go.run(new WebAssembly.Instance(wasm, go.importObject));
          // Exercise both single- and double-byte UTF-8 representations of
          // VB byte strings, including the repeated InStrB path on large files.
          const body = Uint8Array.from({ length: 128 * 1024 }, (_, i) => i % 256);
          for (const pos of [400, 92000]) body.set(new TextEncoder().encode('marker'), pos);
          const res = await leadRequest({ method: 'POST', url: req.url, headers: {}, body });
          const output = new TextDecoder().decode(res.body);
          const changes = vfs.changed();
          // Cross the SQLite row limit and remount before flushing any mirror.
          const data = new Uint8Array(3 * 1024 * 1024).fill(97);
          data[data.length - 1] = 109;
          const { O_CREAT, O_WRONLY } = fs.constants;
          function call(name, ...args) {
            let value;
            fs[name](...args, (e, v) => { if (e) throw e; value = v; });
            return value;
          }
          const fd = call('open', '/www/Images/upload/part.bin', O_CREAT | O_WRONLY);
          call('write', fd, data, 0, data.length, null);
          call('close', fd);
          const restored = mount();
          await restored.flush();
          const binary = restored.read('/www/temp/binary.dat');
          const notePath = '/www/images/upload/note.txt';
          const partPath = '/www/images/upload/part.bin';
          const note = new TextDecoder().decode(restored.read(notePath));
          const part = restored.read(partPath);
          let mirrored = false;
          if (this.bucket) {
            const copy = await this.bucket.get('images/upload/note.txt');
            const meta = await this.bucket.head('images/upload/part.bin');
            mirrored = new TextDecoder().decode(await copy.arrayBuffer()) === note && meta.size === part.length;
          }
          call('unlink', partPath);
          call('unlink', notePath);
          const afterDelete = mount();
          await afterDelete.flush();
          return Response.json({
            binary: binary.length === body.length && binary.every((v, i) => body[i] === v),
            output, changes, note, mirrored,
            intact: part.length === data.length && part.every((v, i) => data[i] === v),
            deleted: !afterDelete.read('/www/temp/old.txt') && !afterDelete.read(partPath)
              && !afterDelete.read(notePath) && !(await this.bucket?.head('images/upload/part.bin')),
            remainingChunks: this.storage.sql.exec(
              'SELECT count(*) AS n FROM lead_fs_parts WHERE path IN (?,?)', partPath, notePath
            ).one().n,
          });
        }
      }
    ` },
    { type: 'ESModule', path: 'fs/index.js' },
    { type: 'ESModule', path: '.build/wasm_exec.js' },
    { type: 'CompiledWasm', path: '.build/forum.wasm' },
  ],
}));
try {
  const response = await mf.dispatchFetch('http://localhost/TEST.asp');
  const result = await response.text();
  assert.ok(response.ok, result);
  assert.deepEqual(JSON.parse(result), {
    output: 'True|401|92001', binary: true,
    changes: ['/www/images/upload/note.txt', '/www/Temp/Old.txt', '/www/temp/binary.dat'],
    note: '论坛', mirrored: mirror, intact: true, deleted: true, remainingChunks: 0,
  });
  console.log('PASS: ASP file streams, SQLite upload recovery and deletion' + (mirror ? ' with R2' : ''));
} finally {
  await mf.dispose();
}
