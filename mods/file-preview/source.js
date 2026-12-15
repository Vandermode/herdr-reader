import { exec } from "herdr";

// The path and stamp are separate argv values. Read only changed regular files.
const probe = [
  "import os, stat, sys",
  "path,known,mode=sys.argv[1:]",
  "s=os.stat(path)",
  "if not stat.S_ISREG(s.st_mode):sys.exit('Expected a regular file')",
  "key='%d:%d:%d:%d:%d'%(s.st_size,s.st_dev,s.st_ino,s.st_mtime_ns,s.st_ctime_ns)",
  "print(key,flush=True)",
  "if mode=='stat' or key==known:sys.exit()",
  "with open(path,'rb') as src:",
  " if mode=='tail':src.seek(max(0,s.st_size-262144))",
  " data=src.read(262144 if mode=='tail' else 1048576)",
  " if b'\\0' in data:sys.exit('Binary file. Use Download instead.')",
  " sys.stdout.buffer.write(data.decode('utf8','replace').encode())"
].join("\n");

export async function snapshot(doc,mode,known="") {
  const r=await exec("python3",["-I","-c",probe,doc.file,known,mode],{on:doc.on,timeout:9000});
  if(r.code!==0)throw Error(r.stderr.trim().split("\n").pop()||"Cannot read file");
  const i=r.stdout.indexOf("\n"), stamp=r.stdout.slice(0,i);
  if(i<0 || !/^\d+:\d+:\d+:-?\d+:-?\d+$/.test(stamp))throw Error("Invalid file metadata");
  return {stamp,text:r.stdout.slice(i+1),size:Number(stamp.split(":")[0])};
}

export function mark(text,line,last){
  let start=0;
  for(let i=1;i<line;i++){
    const next=text.indexOf("\n",start);
    if(next<0)return null;
    start=next+1;
  }
  let end=start;
  for(let i=line;i<=Math.max(line,last);i++){
    const next=text.indexOf("\n",end);
    if(next<0)return {start,end:text.length};
    end=next+1;
  }
  return {start,end:end-1};
}

export function language(file) {
  const ext=file.split(".").pop().toLowerCase();
  return ({pyi:"py",pyx:"py",ipynb:"json",jsonc:"json",mjs:"js",cjs:"js",ts:"js",tsx:"js",jsx:"js",
    slurm:"sh",sbatch:"sh",zsh:"sh",bash:"sh",yml:"yaml",hpp:"cpp",cc:"cpp",cu:"cpp",
    cuh:"cpp",cxx:"cpp",m:"matlab",sty:"tex",bib:"tex",patch:"diff",toml:"yaml"})[ext]||ext;
}
