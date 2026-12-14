import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile, mkdtemp, symlink, rm, utimes } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import katex from 'katex';
import puppeteer from 'puppeteer';

function styles() {
  const dir = fileURLToPath(new URL('node_modules/katex/dist/', import.meta.url));
  return readFileSync(join(dir, 'katex.min.css'), 'utf8').replace(
    /url\(fonts\/([\w-]+\.woff2)\)[^;}]+/g, (_, file) =>
      'url(data:font/woff2;base64,' + readFileSync(join(dir, 'fonts', file)).toString('base64') + ') format("woff2")');
}

// Let the headless browser use the Windows CJK font on minimal WSL installs.
async function fontEnv(temp) {
  const font = '/mnt/c/Windows/Fonts/msyh.ttc';
  if (process.platform !== 'linux' || !existsSync(font)) return {};
  await symlink(font, join(temp, 'msyh.ttc'));
  const config = join(temp, 'fonts.conf');
  await writeFile(config, '<fontconfig><include>/etc/fonts/fonts.conf</include><dir prefix="relative">.</dir></fontconfig>');
  return { FONTCONFIG_FILE: config };
}

// One offline browser per batch of misses. Only KaTeX-generated HTML reaches
// the page. No terminal rows, source Markdown, network requests or page scripts.
export async function typeset(equations, root, dark) {
  const dir = join(root, 'data/md-viewer/media');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const results = [], missing = [];
  for (const tex of equations.slice(0, 32)) {
    const i = results.push({ type: 'error', text: 'Unable to typeset equation.' }) - 1;
    if (typeof tex !== 'string' || !tex.trim() || tex.length > 4096) continue;
    const id = createHash('sha256').update(JSON.stringify(['math-v1', dark, tex])).digest('hex');
    const path = join(dir, id + '.png');
    const block = png => ({ type: 'image', path: 'data/md-viewer/media/' + id + '.png',
      width: png.readUInt32BE(16), height: png.readUInt32BE(20), pixelRatio: 2 });
    try {
      const png = await readFile(path);
      if (png.subarray(0,8).toString('hex') === '89504e470d0a1a0a') {
        results[i] = block(png);
        await utimes(path, new Date(), new Date());
        continue;
      }
    } catch {}
    try {
      const html = katex.renderToString(tex, { displayMode: true, output: 'html',
        trust: false, strict: 'ignore', throwOnError: true, maxSize: 12, maxExpand: 500 });
      if (html.length <= 300000) missing.push({ i, path, block, html });
    } catch {} // An invalid equation does not discard the others.
  }
  if (!missing.length) return results;
  let browser;
  const temp = await mkdtemp(join(tmpdir(), 'herdr-math-'));
  try {
    browser = await puppeteer.launch({ headless: true, timeout: 12000,
      env: { ...process.env, ...await fontEnv(temp) },
      args: ['--disable-background-networking', '--disable-sync', '--disable-extensions'] });
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setOfflineMode(true);
    await page.setViewport({ width: 1600, height: 500, deviceScaleFactor: 2 });
    const css = styles();
    for (const { i, path, block, html } of missing) {
      try {
        await page.setContent('<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; font-src data:"><style>' +
          css + 'body{margin:0;background:transparent}article{display:inline-block;padding:10px;font-size:19px;color:' +
          (dark ? '#e9edf5' : '#172639') + '}.katex-display{margin:0}</style><article>' + html + '</article>');
        await page.evaluate(() => document.fonts.ready.then(() => true));
        const bounds = await page.$eval('article', el => ({ x: 0, y: 0, width: el.scrollWidth, height: el.scrollHeight }));
        if (bounds.width > 3500 || bounds.height > 1200) continue;
        const png = Buffer.from(await page.screenshot({ clip: bounds, omitBackground: true, captureBeyondViewport: true }));
        await writeFile(path, png, { mode: 0o600 });
        results[i] = block(png);
      } catch {}
    }
  } finally {
    await browser?.close();
    await rm(temp, { recursive: true, force: true });
  }
  return results;
}
