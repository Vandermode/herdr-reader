import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,readdirSync,statSync,unlinkSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
const mod = import.meta.dirname;
const [on,file,page] = process.argv.slice(2);
function fail(msg) { console.error(msg); process.exit(1); }
if (!/^\/.*\.pdf$/i.test(file) || !/^[1-9]\d{0,6}$/.test(page) || on.startsWith('-')) fail('Invalid PDF path or page.');
const python = ['-I','-c',readFileSync(join(mod,'remote.py'),'utf8'),file,page];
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
const end = stdout.indexOf(10), count = Number(stdout.subarray(0,end).toString());
const png = stdout.subarray(end+1);
if (end<1 || !Number.isInteger(count) || count<Number(page) || png.length < 24 ||
    png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a') fail('Incomplete PDF response.');
const dir = join(mod,'../../data/file-preview');
mkdirSync(dir,{recursive:true,mode:0o700});
const name = createHash('sha256').update(png).digest('hex')+'.png';
try { writeFileSync(join(dir,name),png,{mode:0o600,flag:'wx'}); }
catch(e) { if (e.code!=='EEXIST') throw e; }
const entries = readdirSync(dir).filter(f=>f!==name && /^[a-f0-9]{64}\.png$/.test(f));
let bytes = png.length;
for(const f of entries.map(f=>join(dir,f)).map(path=>({path,s:statSync(path,{throwIfNoEntry:false})}))
    .filter(f=>f.s).sort((a,b)=>b.s.mtimeMs-a.s.mtimeMs)) {
  bytes += f.s.size;
  if(bytes>192*1024*1024 || Date.now()-f.s.mtimeMs>7*86400000) try {unlinkSync(f.path);} catch {}
}
console.log(JSON.stringify({path:'data/file-preview/'+name,count,width:png.readUInt32BE(16),height:png.readUInt32BE(20)}));
