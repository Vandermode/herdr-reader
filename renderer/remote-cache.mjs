import { createHash, randomUUID } from 'node:crypto';
import { closeSync, copyFileSync, lstatSync, mkdirSync, openSync, readFileSync, readSync,
  readdirSync, renameSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const day = 86400000;
const hash = data => createHash('sha256').update(data).digest('hex');
const digestName = /^[a-f0-9]{64}$/;

// Original files may be 100 MiB. Verify their contents without buffering the whole file.
function digestFile(path) {
  const h = createHash('sha256'), chunk = Buffer.allocUnsafe(256 * 1024);
  const fd = openSync(path, 'r');
  try {
    let n;
    while ((n = readSync(fd, chunk))) h.update(chunk.subarray(0, n));
    return h.digest('hex');
  } finally { closeSync(fd); }
}

function publish(path, write) {
  const tmp = path + '.' + randomUUID() + '.tmp';
  try { write(tmp); renameSync(tmp, path); }
  finally { try { unlinkSync(tmp); } catch {} }
}

// Cache payloads are immutable. The small per-source record points to the last
// complete one. Neither paths nor hostnames are used as filenames or stored in JSON.
export function remoteCache(dir, kind, machine, file, page = 0) {
  const original = kind === 'original';
  const extension = original ? '.bin' : '.png';
  const ttl = (kind === 'image' ? 1 : 7) * day;
  const limit = (original ? 256 : 192) * 1024 * 1024;
  const id = hash(JSON.stringify(['reader-v1', kind, machine, file, page]));
  const record = join(dir, id + '.json');
  function get() {
    try {
      const s = lstatSync(record);
      if (!s.isFile() || s.size > 1024 || Date.now() - s.mtimeMs > ttl) return null;
      const { version, digest, count } = JSON.parse(readFileSync(record, 'utf8'));
      if (typeof version !== 'string' || !version || version.length > 180 || typeof digest !== 'string' || !digestName.test(digest)) return null;
      const name = digest + extension, path = join(dir, name);
      const info = lstatSync(path);
      if (!info.isFile() || info.size > limit || Date.now() - info.mtimeMs > ttl) return null;
      if (kind === 'pdf' && (!Number.isSafeInteger(count) || count < page)) return null;
      const bytes = original ? null : readFileSync(path);
      if ((original ? digestFile(path) : hash(bytes)) !== digest) return null;
      const now = new Date();
      utimesSync(path, now, now);
      utimesSync(record, now, now);
      return { name, path, bytes, version, count };
    } catch { return null; }
  }
  function put(version, source, count) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const digest = original ? digestFile(source) : hash(source);
    const name = digest + extension, path = join(dir, name);
    publish(path, tmp => original ? copyFileSync(source, tmp) : writeFileSync(tmp, source, { flag: 'wx', mode: 0o600 }));
    if (version) publish(record, tmp => writeFileSync(tmp, JSON.stringify({ version, digest, count }), { flag: 'wx', mode: 0o600 }));
    try { prune(dir, extension, ttl, limit, path, record); } catch {} // Maintenance cannot break a preview.
    return name;
  }
  return { get, put };
}

function prune(dir, extension, ttl, limit, current, record) {
  const entries = [];
  for (const name of readdirSync(dir)) {
    if (!digestName.test(name.slice(0,64)) || ![extension, '.json'].includes(name.slice(64))) continue;
    const path = join(dir, name);
    if (path === current || path === record) continue;
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (info?.isFile()) entries.push({ path, info });
  }
  let bytes = lstatSync(current).size;
  for (const { path, info } of entries.sort((a,b) => b.info.mtimeMs - a.info.mtimeMs)) {
    if (Date.now() - info.mtimeMs > ttl || bytes + info.size > limit) {
      try { unlinkSync(path); } catch {}
    } else bytes += info.size;
  }
}
