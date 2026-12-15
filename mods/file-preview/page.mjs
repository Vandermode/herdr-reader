import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {remoteCache} from './cache.mjs';
import {homedir} from 'node:os';
import {join} from 'node:path';
const mod = import.meta.dirname;
const [on,file,page,mode] = process.argv.slice(2);
function fail(msg) { console.error(msg); process.exit(1); }
if (!/^\/.*\.pdf$/i.test(file) || !/^[1-9]\d{0,6}$/.test(page) || on.startsWith('-')) fail('Invalid PDF path or page.');
const python = ['-I','-c',readFileSync(join(mod,'remote.py'),'utf8'),file,page];
const cache = remoteCache(join(mod,'../../data/file-preview'),'pdf',on,file,Number(page));
const cached = on && mode !== 'refresh' ? cache.get() : null;
if (on) python.push(cached?.version || '-');
const mac = process.platform === 'darwin';
const [program,...args] = on ? [
  join(homedir(),'.local/bin/hc'), 'exec','--on',on,'--','python3',...python
] : mac ? [join(mod,'render-mac'),file,page] : ['/usr/bin/python3',...python];
// The WSL installation can use its own Poppler bundle or Ubuntu's system tools.
const poppler = join(homedir(),'.local/share/herdr-reader/poppler-24.02.0-9.11/usr');
const env = on || mac ? process.env : {...process.env,PATH:join(poppler,'bin')+':/usr/bin:/bin',
  LD_LIBRARY_PATH:join(poppler,'lib/x86_64-linux-gnu')};
const {status,error,stdout,stderr} = spawnSync(program,args,{env,timeout:55000,maxBuffer:32*1024*1024});
if (error || status) fail(error?.message || stderr.toString().slice(-320) || 'Cannot render PDF.');
const hit = cached && stdout.equals(Buffer.from('unchanged\n'));
const first = on ? stdout.indexOf(10) : -1;
const version = on && !hit ? stdout.subarray(0,first).toString() : null;
if (on && !hit && !/^\d+:\d+:\d+:-?\d+:-?\d+$/.test(version)) fail('Invalid PDF version.');
const end = stdout.indexOf(10,first+1);
const count = hit ? cached.count : Number(stdout.subarray(first+1,end).toString());
const png = hit ? cached.bytes : stdout.subarray(end+1);
if ((!hit && end<=first+1) || !Number.isSafeInteger(count) || count>100000 || count<Number(page) || png.length < 24 ||
    png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a') fail('Incomplete PDF response.');
const name = hit ? cached.name : cache.put(version,png,count);
console.log(JSON.stringify({version:hit?cached.version:version,path:'data/file-preview/'+name,count,width:png.readUInt32BE(16),height:png.readUInt32BE(20)}));
