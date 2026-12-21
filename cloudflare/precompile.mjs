// Build the three immutable guest programs with the same engine, paths and
// include resolver used in production. The resulting bundle still executes
// all ASP, session handling and SQL queries for each request.
import {readFileSync, appendFileSync} from 'node:fs';
import './.build/wasm_exec.js';
import {unpack} from './files.js';
import {installFS} from './fs/index.js';

const file = '.stage/private.bin';
const bytes = readFileSync(file);
installFS(unpack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length)));
const go = new Go();
const {instance} = await WebAssembly.instantiate(readFileSync('.build/forum.wasm'), go.importObject);
go.run(instance);
for (const path of ['/www/boards.asp', '/www/b/b.asp', '/www/a/a.asp']) {
  const program = leadGuestProgram(path);
  if (!(program instanceof Uint8Array)) throw new Error(String(program));
  const name = Buffer.from('/bytecode' + path);
  const header = Buffer.alloc(6);
  header.writeUInt16LE(name.length);
  header.writeUInt32LE(program.length, 2);
  appendFileSync(file, Buffer.concat([header, name, program]));
  console.log('Precompiled', path, program.length, 'bytes');
}
