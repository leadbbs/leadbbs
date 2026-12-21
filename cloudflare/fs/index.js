// Go's syscall/fs_js.go expects Node-style fs callbacks. The source bundle is
// immutable. Each Durable Object keeps a private, case-insensitive overlay.
const flags = {
  O_WRONLY: 1, O_RDWR: 2, O_CREAT: 64, O_EXCL: 128, O_TRUNC: 512,
  O_APPEND: 1024, O_DIRECTORY: 65536,
};
const chunkSize = 512 * 1024;  // Keep SQLite rows below the 2 MB limit.
const parent = path => path.slice(0, path.lastIndexOf('/')) || '/';
const basename = path => path.slice(path.lastIndexOf('/') + 1);
const isUpload = path => /^\/www\/(article\/)?images\/upload\//.test(path);
const fail = code => { throw Object.assign(new Error(code), { code }); };

function callback(method) {
  return (...args) => {
    const done = args.pop();
    let result;
    try {
      result = method(...args);
    } catch (err) {
      // syscall.mapJSError only accepts known POSIX error codes.
      if (/^E[A-Z]+$/.test(err.code)) return done(err);
      console.error('Virtual filesystem error', err);
      return done({ code: 'EIO' });
    }
    done(null, result);
  };
}

export function installFS(files, storage = null, bucket = null) {
  const sql = storage?.sql;
  const nodes = new Map();
  const bundled = new Set();
  const descriptors = new Map();
  const changes = new Set();
  const uploads = new Set();
  let inode = 0, nextFD = 3, cwd = '/www';

  function resolve(...args) {
    const parts = [];
    for (const path of [cwd, ...args]) {
      const normalized = path.replaceAll('\\', '/');
      if (normalized.startsWith('/')) parts.length = 0;
      for (const component of normalized.split('/')) {
        if (component === '..') parts.pop();
        else if (component && component !== '.') parts.push(component);
      }
    }
    return '/' + parts.join('/');
  }
  const key = path => resolve(path).toLowerCase();
  const lookup = path => nodes.get(key(path)) ?? fail('ENOENT');
  const fd = number => descriptors.get(number) ?? fail('EBADF');
  function dir(path) {
    const node = lookup(path);
    if (!node.dir) fail('ENOTDIR');
    return node;
  }
  function put(path, dir, data, size = data?.length ?? 0, time = Date.now()) {
    const node = { ino: ++inode, path, dir, data, size, time };
    nodes.set(key(path), node);
    return node;
  }
  function mount(path) {
    if (nodes.has(key(path))) return;
    if (path !== '/') mount(parent(path));
    put(path, true);
  }

  for (const p of ['/www', '/sessions', '/tmp', '/www/temp', '/www/data/backup',
    '/www/images/temp', '/www/images/upload/face', '/www/article/images/upload']) mount(p);
  for (const [path, data] of files) {
    const full = resolve(path);
    if (path.endsWith('/') || data == null) mount(full);
    else {
      mount(parent(full));
      put(full, false, data);
    }
  }
  for (const path of nodes.keys()) bundled.add(path);

  if (sql) {
    sql.exec(`CREATE TABLE IF NOT EXISTS lead_fs (
      path TEXT PRIMARY KEY, name TEXT, kind TEXT, size INTEGER, mtime INTEGER, pending INTEGER)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS lead_fs_parts (
      path TEXT, part INTEGER, data BLOB, PRIMARY KEY (path, part))`);
    for (const row of sql.exec('SELECT * FROM lead_fs')) {
      if (row.pending) uploads.add(row.path);
      if (row.kind === 'deleted') nodes.delete(row.path);
      else put(row.name, row.kind === 'dir', undefined, row.size, row.mtime);
    }
  }

  // Read modified data only when accessed, so an upload archive can be larger
  // than the isolate's heap. The SQL copy also lets Go read synchronously.
  function bytes(node) {
    if (node.dir) fail('EISDIR');
    if (node.data) return node.data;
    const data = new Uint8Array(node.size);
    for (const row of sql.exec('SELECT part, data FROM lead_fs_parts WHERE path=?', key(node.path))) {
      data.set(new Uint8Array(row.data), row.part * chunkSize);
    }
    return data;
  }
  function save(node, deleted = false) {
    const path = key(node.path);
    const pending = !!bucket && isUpload(path) && !node.dir;
    if (sql && !path.startsWith('/tmp/')) {
      const persist = () => {
        sql.exec('DELETE FROM lead_fs_parts WHERE path=?', path);
        if (deleted && !bundled.has(path) && !pending) {
          sql.exec('DELETE FROM lead_fs WHERE path=?', path);
          return;
        }
        const kind = deleted ? 'deleted' : node.dir ? 'dir' : 'file';
        sql.exec('INSERT OR REPLACE INTO lead_fs VALUES (?, ?, ?, ?, ?, ?)',
          path, node.path, kind, node.size, node.time, Number(pending));
        if (kind === 'file') {
          for (let pos = 0; pos < node.size; pos += chunkSize) {
            const part = node.data.slice(pos, pos + chunkSize);
            sql.exec('INSERT INTO lead_fs_parts VALUES (?, ?, ?)', path, pos / chunkSize, part.buffer);
          }
        }
      };
      if (storage.transactionSync) storage.transactionSync(persist);
      else persist();
      node.data = undefined;
    }
    if (pending) uploads.add(path);
    if (path.startsWith('/www/')) changes.add(node.path);
    node.dirty = false;
  }
  function sync(node) {
    if (node.dirty && nodes.get(key(node.path)) === node) save(node);
  }
  function resize(node, size) {
    if (node.dir) fail('EISDIR');
    if (size < 0) fail('EINVAL');
    const data = new Uint8Array(size);
    if (size && node.size) data.set(bytes(node).subarray(0, size));
    node.data = data;
    node.size = size;
    node.time = Date.now();
    node.dirty = true;
  }
  function stat(node) {
    const { ino, dir, time, size } = node;
    return {
      ino, dev: 1, mode: dir ? 0o40755 : 0o100644, nlink: 1, uid: 1, gid: 1, rdev: 0,
      size, blksize: 4096, blocks: Math.ceil(size / 512),
      atimeMs: time, mtimeMs: time, ctimeMs: time, isDirectory: () => dir,
    };
  }
  function readdir(path) {
    dir(path);
    const names = [];
    const full = key(path);
    for (const [name, node] of nodes) {
      if (name !== '/' && parent(name) === full) names.push(basename(node.path));
    }
    return names.sort();
  }
  function remove(path, isDir) {
    const node = lookup(path);
    if (node.dir !== isDir) fail(node.dir ? 'EISDIR' : 'ENOTDIR');
    if (isDir && readdir(path).length) fail('ENOTEMPTY');
    save(node, true);
    nodes.delete(key(path));
  }
  function rename(from, to) {
    const node = lookup(from);
    if (key(from) === key(to)) return;
    if (key(to).startsWith(key(from) + '/')) fail('EINVAL');
    dir(parent(resolve(to)));
    if (nodes.has(key(to))) remove(to, node.dir);
    const children = node.dir ? readdir(from) : [];
    const data = node.dir ? undefined : bytes(node);
    save(put(resolve(to), node.dir, data, node.size, node.time));
    for (const name of children) rename(from + '/' + name, to + '/' + name);
    remove(from, node.dir);
  }

  const decoder = new TextDecoder();
  let log = '';
  function writeSync(number, data) {
    if (number !== 1 && number !== 2) fail('EBADF');
    log += decoder.decode(data, { stream: true });
    const at = log.lastIndexOf('\n');
    if (at >= 0) {
      console.log(log.slice(0, at));
      log = log.slice(at + 1);
    }
    return data.length;
  }

  const fs = {
    open(path, mode) {
      let node = nodes.get(key(path));
      if (node && (mode & flags.O_CREAT) && (mode & flags.O_EXCL)) fail('EEXIST');
      if (!node) {
        if (!(mode & flags.O_CREAT)) fail('ENOENT');
        dir(parent(resolve(path)));
        node = put(resolve(path), false, new Uint8Array());
        node.dirty = true;
      }
      const writable = !!(mode & (flags.O_WRONLY | flags.O_RDWR));
      if (node.dir && writable) fail('EISDIR');
      if (!node.dir && (mode & flags.O_DIRECTORY)) fail('ENOTDIR');
      if (mode & flags.O_TRUNC) resize(node, 0);
      const number = nextFD++;
      descriptors.set(number, { node, mode, writable, pos: 0 });
      return number;
    },
    close(number) {
      const handle = fd(number);
      descriptors.delete(number);
      sync(handle.node);
    },
    read(number, buffer, offset, length, position) {
      const h = fd(number);
      if (h.mode & flags.O_WRONLY) fail('EBADF');
      const start = position ?? h.pos;
      const data = bytes(h.node).subarray(start, start + length);
      buffer.set(data, offset);
      if (position == null) h.pos += data.length;
      return data.length;
    },
    write(number, buffer, offset, length, position) {
      const data = buffer.subarray(offset, offset + length);
      if (number === 1 || number === 2) return writeSync(number, data);
      const h = fd(number);
      if (!h.writable) fail('EBADF');
      const start = h.mode & flags.O_APPEND ? h.node.size : position ?? h.pos;
      resize(h.node, Math.max(start + length, h.node.size));
      h.node.data.set(data, start);
      if (position == null) h.pos = start + length;
      return length;
    },
    mkdir(path) {
      if (nodes.has(key(path))) fail('EEXIST');
      dir(parent(resolve(path)));
      save(put(resolve(path), true));
    },
    ftruncate(number, size) {
      if (!fd(number).writable) fail('EBADF');
      resize(fd(number).node, size);
    },
    truncate(path, size) {
      const node = lookup(path);
      resize(node, size);
      sync(node);
    },
    utimes(path, _atime, mtime) {
      const node = lookup(path);
      if (!node.dir) node.data = bytes(node);
      node.time = mtime * 1000;
      save(node);
    },
    rename, readdir,
    rmdir: path => remove(path, true),
    unlink: path => remove(path, false),
    fsync: number => sync(fd(number).node),
    fstat: number => stat(fd(number).node),
    stat: path => stat(lookup(path)),
    lstat: path => stat(lookup(path)),
    readlink: () => fail('EINVAL'),
    chmod: path => { lookup(path); },
    fchmod: number => { fd(number); },
  };
  globalThis.fs = { constants: flags, writeSync };
  for (const [name, method] of Object.entries(fs)) globalThis.fs[name] = callback(method);
  for (const name of ['symlink', 'link', 'chown', 'fchown', 'lchown']) {
    globalThis.fs[name] = callback(() => fail('ENOSYS'));
  }
  globalThis.path = { resolve };
  // wasm_exec.js provides a process shim whose cwd throws ENOSYS.
  if (!globalThis.process?.versions?.node) {
    globalThis.process = {
      getuid: () => 1, getgid: () => 1, geteuid: () => 1, getegid: () => 1,
      getgroups: () => [1], pid: 1, ppid: 0, umask: () => 0o022,
      cwd: () => cwd,
      chdir: path => { cwd = dir(path).path; },
    };
  }

  return {
    hasFile(path) {
      return nodes.get(key(path))?.dir === false;
    },
    read(path) {
      const node = nodes.get(key(path));
      if (node && !node.dir) return bytes(node);
    },
    installConfig(data) {
      const path = '/www/inc/BBSSetup.asp';
      const node = lookup(path);
      resize(node, data.length);
      node.data.set(data);
      save(node);
    },
    removeSession(path) {
      if (!/^\/sessions\/[a-z]{24}\.g3ses$/i.test(path)) throw new Error('Invalid session path');
      remove(path, false);
    },
    changed() {
      const paths = [...changes];
      changes.clear();
      return paths;
    },
    // Writes are durable before any network I/O. Pending R2 operations are
    // retried on the next request, including after a Durable Object restart.
    async flush() {
      if (!bucket) return;
      for (const path of uploads) {
        const node = nodes.get(path);
        const target = path.slice('/www/'.length);
        if (node) await bucket.put(target, bytes(node));
        else await bucket.delete(target);
        if (node || bundled.has(path)) sql?.exec('UPDATE lead_fs SET pending=0 WHERE path=?', path);
        else sql?.exec('DELETE FROM lead_fs WHERE path=?', path);
        uploads.delete(path);
      }
    },
  };
}
