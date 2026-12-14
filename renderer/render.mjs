import { readFile, writeFile, mkdir, readdir, lstat, unlink, utimes } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { marked } from 'marked';
import sharp from 'sharp';
import { remoteCache } from './remote-cache.mjs';
const run = promisify(execFile);

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_REMOTE_IMAGE_BYTES = 5 * 1024 * 1024;

function imagePath(source, file, imageFile, remote = false) {
  if (imageFile) return file;
  if (/^(https?:\/\/|data:)/i.test(source)) return null;
  if (source.startsWith('file:')) return fileURLToPath(source, remote ? { windows: false } : undefined);
  const paths = remote ? path.posix : path;
  return paths.resolve(paths.dirname(file), decodeURIComponent(source));
}

// Plan remote reads locally with the same Markdown parser used for rendering.
export function remoteImagePaths({ text, file, imageFile = false }) {
  if (imageFile) return [file];
  const paths = new Set();
  marked.walkTokens(marked.lexer(text), token => {
    if (token.type !== 'image') return;
    try {
      const resolved = imagePath(token.href, file, false, true);
      if (resolved) paths.add(resolved);
    } catch {} // Invalid URLs are reported alongside the image during rendering.
  });
  return [...paths];
}

async function cleanupCache(cache) {
  const cutoff = Date.now() - CACHE_TTL_MS;
  for (const name of await readdir(cache)) {
    if (!/^[a-f0-9]{64}\.(png|mmd)$/.test(name)) continue;
    const file = path.join(cache, name);
    try {
      const info = await lstat(file);
      if (info.isFile() && info.mtimeMs < cutoff) await unlink(file);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

function imagePlan(request) {
  const paths = remoteImagePaths(request);
  if (!request.machine) return paths;
  const dir = path.join(request.root, 'data/md-viewer/media');
  return paths.map(file => {
    const cached = !request.refresh && remoteCache(dir, 'image', request.machine, file).get();
    return { file, version: cached?.version || '' };
  });
}

async function equations(tex, root, dark) {
  const { typeset } = await import('./math.mjs');
  const result = await typeset(tex, root, dark);
  await cleanupCache(path.join(root, 'data/md-viewer/media')).catch(() => {});
  return result;
}

export async function render({ text, file, root, dark = false, imageFile = false, remoteImages, machine }) {
  const cache = path.join(root, 'data/md-viewer/media');
  await mkdir(cache, { recursive: true });
  const blocks = [];
  const markdown = text => {
    if (!text) return;
    const previous = blocks.at(-1);
    if (previous?.type === 'markdown') previous.text += text;
    else if (text.trim()) blocks.push({ type: 'markdown', text });
  };
  async function picture(source, alt, diagram = false) {
    try {
      let bytes, remote, version;
      if (diagram) {
        const key = createHash('sha256').update('transparent-2x-v2:' + source + dark).digest('hex');
        const output = path.join(cache, key + '.png');
        try { bytes = await readFile(output); await utimes(output, new Date(), new Date()); } catch {
          const input = path.join(cache, key + '.mmd');
          await writeFile(input, source);
          await run(process.execPath, [fileURLToPath(new URL('node_modules/@mermaid-js/mermaid-cli/src/cli.js', import.meta.url)), '-i', input, '-o', output, '-t', dark ? 'dark' : 'default', '-b', 'transparent', '-s', '2', '-q'], { timeout: 20000, maxBuffer: 1024 * 1024 });
          bytes = await readFile(output);
        }
        // Keep the source with a reused diagram, using mtime as last-used time.
        try { await utimes(path.join(cache, key + '.mmd'), new Date(), new Date()); } catch {}
      } else if (!imageFile && /^https?:\/\//i.test(source)) {
        const response = await fetch(source, { signal: AbortSignal.timeout(10000) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        bytes = Buffer.from(await response.arrayBuffer());
      } else if (!imageFile && source.startsWith('data:')) {
        const match = /^data:image\/[^;,]+(;base64)?,([\s\S]*)$/.exec(source);
        if (!match) throw new Error('Unsupported data URL');
        bytes = match[1] ? Buffer.from(match[2], 'base64') : Buffer.from(decodeURIComponent(match[2]));
      } else {
        const resolved = imagePath(source, file, imageFile, remoteImages !== undefined);
        if (remoteImages !== undefined) {
          const entry = remoteImages[resolved];
          if (!entry) throw new Error('Remote image was not fetched');
          if (entry.error) throw new Error(entry.error);
          if (machine && entry.version) {
            remote = remoteCache(cache, 'image', machine, resolved);
            version = entry.version;
            if (entry.unchanged) {
              const hit = remote.get();
              if (hit?.version !== version) throw new Error('Image cache changed. Refresh to retry.');
              blocks.push({ type: 'image', path: 'data/md-viewer/media/' + hit.name,
                width: hit.bytes.readUInt32BE(16), height: hit.bytes.readUInt32BE(20), pixelRatio: 1, alt });
              return;
            }
          }
          bytes = Buffer.from(entry.base64, 'base64');
          if (bytes.length > MAX_REMOTE_IMAGE_BYTES) throw new Error('Remote image exceeds the 5 MiB preview limit');
        } else bytes = await readFile(resolved);
      }
      const png = await sharp(bytes, { limitInputPixels: 40000000 }).rotate().resize({ width: diagram ? 3200 : 1600, height: diagram ? 4800 : 2400, fit: 'inside', withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true });
      const name = remote ? remote.put(version, png.data) : createHash('sha256').update(png.data).digest('hex') + '.png';
      if (!remote) await writeFile(path.join(cache, name), png.data);
      blocks.push({ type: 'image', path: 'data/md-viewer/media/' + name, width: png.info.width, height: png.info.height, pixelRatio: diagram ? 2 : 1, alt });
    } catch (error) {
      blocks.push({ type: 'error', text: `${diagram ? 'Mermaid diagram' : 'Image' + (alt ? ' “' + alt + '”' : '')}: ${String(error.message).slice(0, 300)}` });
      if (diagram) markdown('```mermaid\n' + source + '\n```');
    }
  }
  if (imageFile) await picture(file, path.basename(file));
  const math = [];
  for (const token of imageFile ? [] : marked.lexer(text)) {
    if (token.type === 'code' && /^(math|latex|tex)$/i.test(token.lang?.trim()) && math.length < 32) {
      math.push({ index: blocks.length, tex: token.text });
      blocks.push({ type: 'equation', text: token.raw });
      continue;
    }
    if (token.type === 'code' && token.lang?.trim().toLowerCase() === 'mermaid') {
      await picture(token.text, 'Mermaid diagram', true);
      continue;
    }
    // Let the Markdown parser identify images; fenced and inline code remain literal.
    const images = [];
    marked.walkTokens([token], child => { if (child.type === 'image') images.push(child); });
    let rest = token.raw;
    if (!images.length && token.type === 'paragraph') {
      const display = /(?:^|\n)[ \t]*(?:\\\[([\s\S]*?)\\\]|\$\$([\s\S]*?)\$\$)[ \t]*(?=\n|$)/g;
      let offset = 0;
      for (const match of rest.matchAll(display)) {
        if (math.length >= 32) break;
        markdown(rest.slice(offset, match.index));
        math.push({ index: blocks.length, tex: match[1] ?? match[2] });
        blocks.push({ type: 'equation', text: match[0] });
        offset = match.index + match[0].length;
      }
      rest = rest.slice(offset);
    }
    for (const image of images) {
      const offset = rest.indexOf(image.raw);
      if (offset < 0) continue;
      markdown(rest.slice(0, offset));
      await picture(image.href, image.text);
      rest = rest.slice(offset + image.raw.length);
    }
    markdown(rest);
  }
  if (math.length) {
    const rendered = await equations(math.map(m => m.tex), root, dark).catch(() => []);
    math.forEach(({ index }, i) => {
      if (rendered[i]?.type === 'image') blocks[index] = rendered[i];
      else blocks[index].type = 'markdown';
    });
  }
  // Cleanup is best effort: a maintenance failure must not hide the document.
  try { await cleanupCache(cache); } catch (error) { console.error('Cache cleanup:', error.message); }
  return blocks;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const request = JSON.parse(await readFile(process.argv[2], 'utf8'));
    const result = request.mathOnly ? await equations(request.mathOnly, request.root, request.dark)
      : request.listImages ? imagePlan(request) : await render(request);
    console.log(JSON.stringify(result));
  }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
