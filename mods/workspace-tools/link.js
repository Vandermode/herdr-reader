import { exec, openOverlay } from "herdr";

export async function handleLink({source,link}){
  const on=source.machine;
  if(!on || link.kind!=="file")return "pass";
  let file=link.path||link.raw;
  if(!file || /[\x00-\x1f]/.test(file) || file.includes("://"))return "pass";
  if(!file.startsWith("/") && !file.startsWith("~/")){
    if(!source.cwd?.startsWith("/"))return "pass";
    file=source.cwd+"/"+file;
  }
  const script='import os,sys\np=os.path.abspath(os.path.expanduser(sys.argv[1]))\nif os.path.isfile(p) or os.path.isdir(p): print(p)';
  try{
    const r=await exec("python3",["-I","-c",script,file],{on,timeout:5000});
    if(r.code!==0 || !r.stdout.startsWith("/"))return "pass";
    openOverlay({mod:"workspace-tools",kind:"dialog",width:640,height:500,
      props:{tool:"transfer",on,file:r.stdout.replace(/\r?\n$/,"")}});
    return "handled";
  }catch{return "pass";}
}
