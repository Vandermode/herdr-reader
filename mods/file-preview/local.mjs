// Copy a consistent remote snapshot only when requested, using argv, not shell text.
import {spawnSync} from "node:child_process";
import {homedir} from "node:os";
import {join,basename} from "node:path";
import {mkdirSync,mkdtempSync,appendFileSync,rmSync,statSync,readFileSync} from "node:fs";
const [machine,file,mode] = process.argv.slice(2);
const fail=m=>{throw new Error(m)};
const remote=readFileSync(join(import.meta.dirname,"copy.py"),"utf8");
function read(version="stat",offset=0){
  const result=spawnSync(join(homedir(),".local/bin/hc"),["exec","--on",machine,"python3","-c",remote,file,version,String(offset)],
    {timeout:35000,maxBuffer:5*1024*1024});
  if(result.error||result.status!==0) fail(result.error?.message||result.stderr.toString().slice(-280)||"远端读取失败");
  return result.stdout;
}
function copy(){
  const version=read().toString().trim(),size=Number(version.split(":")[0]);
  if(!/^\d+:\d+:\d+:-?\d+:-?\d+$/.test(version)||!Number.isSafeInteger(size)) fail("无法获取文件大小");
  if(size>100*1024*1024) fail("本地副本上限为 100 MiB");
  const root=join(homedir(),"Library/Caches/Herdr/Opened Files");
  mkdirSync(root,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(root,"view-")),path=join(dir,basename(file));
  try{
    appendFileSync(path,"",{flag:"wx",mode:0o600});
    for(let offset=0;offset<size;){
      const bytes=read(version,offset);
      if(bytes.length!==Math.min(4*1024*1024,size-offset)) fail("传输不完整，请重试");
      appendFileSync(path,bytes); offset+=bytes.length;
    }
    return path;
  }catch(e){rmSync(dir,{recursive:true,force:true});throw e}
}
try{
  if(machine.startsWith("-")||!file.startsWith("/")||/[\x00-\x1f]/.test(file)||
    !/\.(pdf|md|markdown|png|jpe?g|gif|webp|svg|avif|tiff?|csv|tsv|txt|json|html?)$/i.test(file)) fail("不支持的文件");
  const path=machine?copy():file;
  if(!statSync(path).isFile()) fail("文件不可用");
  if(mode!=="copy"){
    if(/\.html?$/i.test(path))(await import("../reader/renderer/open-browser.mjs")).openHtml(path);
    else{
      const r=spawnSync("/usr/bin/open",[path],{timeout:15000});
      if(r.error||r.status) fail(r.error?.message||r.stderr.toString()||"无法调用默认应用");
    }
  }
  console.log(path);
}catch(e){console.error(e.message);process.exitCode=1}
