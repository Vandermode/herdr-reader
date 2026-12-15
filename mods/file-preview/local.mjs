// Copy a consistent remote snapshot only when requested, using argv, not shell text.
import {spawnSync} from "node:child_process";
import {homedir} from "node:os";
import {join,basename} from "node:path";
import {mkdirSync,mkdtempSync,appendFileSync,rmSync,statSync,readFileSync,copyFileSync,constants} from "node:fs";
import {remoteCache} from "./cache.mjs";
const [machine,file,mode] = process.argv.slice(2);
const mac=process.platform==="darwin";
const fail=m=>{throw new Error(m)};
const remote=readFileSync(join(import.meta.dirname,"copy.py"),"utf8");
function read(version="stat",offset=0){
  const result=spawnSync(join(homedir(),".local/bin/hc"),["exec","--on",machine,"python3","-I","-c",remote,file,version,String(offset)],
    {timeout:35000,maxBuffer:5*1024*1024});
  if(result.error||result.status!==0) fail(result.error?.message||result.stderr.toString().slice(-280)||"Remote read failed");
  return result.stdout;
}
function copy(){
  const version=read().toString().trim(),size=Number(version.split(":")[0]);
  if(!/^\d+:\d+:\d+:-?\d+:-?\d+$/.test(version)||!Number.isSafeInteger(size)) fail("Cannot read file size");
  if(size>100*1024*1024) fail("Local copies are limited to 100 MiB");
  const root=join(homedir(),mac?"Library/Caches/Herdr/Opened Files":".cache/herdr-reader/opened");
  mkdirSync(root,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(root,"view-")),path=join(dir,basename(file));
  try{
    // Never reuse or overwrite an editable copy. Only the private original is cached.
    const cache=remoteCache(join(root,"..","originals"),"original",machine,file);
    const cached=cache.get();
    if(cached?.version===version && statSync(cached.path).size===size){
      copyFileSync(cached.path,path,constants.COPYFILE_EXCL);
      return path;
    }
    appendFileSync(path,"",{flag:"wx",mode:0o600});
    for(let offset=0;offset<size;){
      const bytes=read(version,offset);
      if(bytes.length!==Math.min(4*1024*1024,size-offset)) fail("Incomplete transfer. Please retry.");
      appendFileSync(path,bytes); offset+=bytes.length;
    }
    try { cache.put(version,path); } catch {} // A successful download can still be opened.
    return path;
  }catch(e){rmSync(dir,{recursive:true,force:true});throw e}
}
try{
  if(machine.startsWith("-")||!file.startsWith("/")||/[\x00-\x1f]/.test(file)||
    !/\.(pdf|md|markdown|png|jpe?g|gif|webp|svg|avif|tiff?|csv|tsv|txt|json|html?)$/i.test(file)) fail("Unsupported file");
  if(!mac && /[\\:*?"<>|]/.test(file)) fail("The path contains a character Windows cannot open.");
  let path=machine?copy():file;
  if(machine && /\.html?$/i.test(path) && mode!=="copy"){
    const script=readFileSync(join(import.meta.dirname,"static_html.py"),"utf8");
    const page=spawnSync(join(homedir(),".local/bin/hc"),["exec","--on",machine,"--","python3","-I","-c",script,file],
      {timeout:45000,maxBuffer:20*1024*1024});
    if(page.error || page.status!==0 || !page.stdout.length)fail("Could not build a static HTML snapshot.");
    path+=".static.html";
    appendFileSync(path,page.stdout,{flag:"wx",mode:0o600});
  }
  if(!statSync(path).isFile()) fail("File unavailable");
  if(mode!=="copy" && mac){
    if(/\.html?$/i.test(path)) (await import("../reader/renderer/open-browser.mjs")).openHtml(path);
    else {
      const r=spawnSync("/usr/bin/open",[path],{timeout:15000});
      if(r.error||r.status) fail(r.error?.message||r.stderr.toString()||"Cannot open the file on this Mac.");
    }
  } else if(mode!=="copy"){
    const win=spawnSync("/usr/bin/wslpath",["-w",path],{encoding:"utf8",timeout:5000});
    if(win.error || win.status || !win.stdout.trim()) fail("Cannot resolve the Windows path.");
    // Keep file names out of command text. Only an explicit Open click invokes the viewer.
    const script = [
      "$ErrorActionPreference='Stop'",
      "$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))",
      "if(!(Test-Path -LiteralPath $p -PathType Leaf)){throw 'File unavailable'}",
      "if($p -notmatch '\\.(pdf|md|markdown|png|jpe?g|gif|webp|svg|avif|tiff?|csv|tsv|txt|json|html?)$'){throw 'Unsupported type'}",
      "Invoke-Item -LiteralPath $p"
    ].join("; ");
    const r=spawnSync("/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe",
      ["-NoLogo","-NoProfile","-WindowStyle","Hidden","-NonInteractive","-Command",script],
      {timeout:15000,input:Buffer.from(win.stdout.trim()).toString("base64")+"\n"});
    if(r.error || r.status) fail("Windows could not open this document.");
  }
  console.log(path);
}catch(e){console.error(e.message);process.exitCode=1}
