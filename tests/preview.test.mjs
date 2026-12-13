import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync, rmSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const mod = join(import.meta.dirname, '../mods/file-preview');
const handler = readFileSync(join(mod, 'link.js'), 'utf8')
  .replace(/^import .*;\n/, '').replace('export async function', 'return async function');
function preview() {
  const events = [], state = new Map([['layout','main-powr']]);
  const click = new Function('run','exec','home','setShared','shared', handler)(
    (...args) => events.push(args), async () => ({ stdout: '/home/guest\n' }),
    () => '/Users/guest', (k,v) => state.set(k,v), k => state.get(k));
  const open = (raw,machine='host') => click({link:{raw},source:{tab:'tab',cwd:'/repo',machine}});
  return { open, events, current: () => state.get('file-preview.current') };
}

test('PDF links preserve remote machine, page and encoded filename; Markdown reuses the panel', async () => {
  const {open, events, current} = preview();
  assert.equal(await open('file:///notes/a%20b.PDF#page=4'), 'handled');
  assert.equal(current().page, 4);
  assert.equal(current().file, '/notes/a b.PDF');
  assert.equal(current().on, 'host');
  await open('./docs/report.md:12');
  assert.equal(current().file, '/repo/docs/report.md');
  assert.deepEqual(events, Array(2).fill(['layout.show', {id:'document-preview'}]));
  await open('~/a.png',null);
  assert.equal(current().file, '/Users/guest/a.png');
  await open('~/a.png');
  assert.equal(current().file, '/home/guest/a.png');
});

test('reject malformed URLs, unsafe characters and unsupported extensions', async () => {
  const {open,events} = preview();
  for (const raw of ['file:///a%00.pdf','file:///x%ab.md','file://other/a.pdf','./script.sh']) {
    assert.equal(await open(raw,null), 'pass');
  }
  assert.equal(events.length,0);
});

test('local open transfers original bytes beyond 8 MiB with literal arguments and a 100 MiB cap',
  {skip:process.platform==='win32'}, t => {
  const home = mkdtempSync(join(tmpdir(),'reader-preview-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const bin=join(home,'.local/bin');
  mkdirSync(bin,{recursive:true});
  writeFileSync(join(bin,'hc'),'#!/bin/sh\nset -eu\ntest "$1" = exec && test "$2" = --on && test "$3" = peer || exit 9\nshift 3\nexec "$@"\n',{mode:0o700});
  const src=join(home,"test ' ; $ report.pdf");
  const data=Buffer.alloc(8*1024*1024+9,0xa5);
  data[4*1024*1024]=0; data[data.length-1]=9;
  writeFileSync(src,data);
  const copy=()=>spawnSync(process.execPath,[join(mod,'local.mjs'),'peer',src,'copy'],
    {encoding:'utf8',env:{...process.env,HOME:home}});
  const r=copy();
  assert.equal(r.status,0,r.stderr);
  assert.ok(readFileSync(r.stdout.trim()).equals(data));
  truncateSync(src,100*1024*1024+1);
  assert.match(copy().stderr,/100 MiB/);
});
