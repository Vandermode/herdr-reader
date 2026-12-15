import { appHome, exec, machines, notify } from "herdr";
import { readFile } from "fs/promises";

const queue = "command -v squeue >/dev/null || exit 127; squeue --me -h -o '%i|%j|%T|%M|%R|%P'";
const jobId=/^\d+(?:_\d+)?$/;
const log = [
  'set -eu',
  'meta=$(scontrol show job -o "$1" 2>/dev/null || true)',
  'path=$(printf "%s" "$meta" | sed -n "s/.* StdOut=\\([^ ]*\\).*/\\1/p")',
  'if [ -z "$path" ]; then path=$(sacct --user="$(id -un)" -j "$1" -n -X -P -o StdOut 2>/dev/null | head -1); fi',
  'case "$path" in /*) ;; *) echo "No stdout path yet" >&2; exit 1;; esac',
  '[ -f "$path" ] || { echo "Waiting for log file" >&2; exit 1; }',
  'tail -c 262144 -- "$path"'
].join("\n");

// Only local configuration can define a jump. Keep private keys on the gateway.
export async function routes(){
  const active=machines().filter(m=>m.layout==="ready");
  const direct=active.map(m=>({name:m.name||"Local",on:m.name}));
  let data;
  try {data=await readFile(appHome()+"/data/workspace-tools/routes.json","utf8");}
  catch{return direct;}
  const configured=JSON.parse(data);
  for(const r of configured){
    if(!/^[\w.-]{1,60}$/.test(r.name) || !/^[\w][\w.-]*(?:@[\w][\w.-]*)?$/.test(r.host) ||
       (r.key && !/^\/[\w./-]+$/.test(r.key)) || !r.on)throw Error("Invalid scheduler route");
    direct.push({...r,offline:!active.some(m=>m.name===r.on)});
  }
  return direct;
}

const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
async function query(r,script,...args){
  const argv=["sh","-c",script,"jobs",...args];
  if(r.host){
    const cmd=argv.map(quote).join(" ");
    argv.splice(0,argv.length,"ssh","-T","-o","BatchMode=yes","-o","ConnectTimeout=6",
      "-o","StrictHostKeyChecking=yes","-o","ClearAllForwardings=yes",
      ...(r.key?["-i",r.key]:[]),r.host,cmd);
  }
  const res=await exec(argv[0],argv.slice(1),{on:r.on,timeout:15000});
  if(res.code!==0)throw Error(res.code===127?"No Slurm":res.stderr.trim().split("\n").pop()?.slice(0,140)||"Unavailable");
  return res.stdout;
}

export function parseJobs(text){
  const rows=[];
  for(const line of text.trim().split("\n")){
    const [id,name,state,elapsed,reason,partition]=line.split("|");
    if(!/^\d+(?:_(?:\d+|\[[\d,:%-]+\]))?$/.test(id)||!partition)continue;
    rows.push({id,name,state,elapsed,reason,partition});
  }
  return rows.sort((a,b)=>Number(b.state==="RUNNING")-Number(a.state==="RUNNING"));
}

export async function readLog(name,id){
  const route=(await routes()).find(r=>r.name===name);
  if(!route || route.offline || !jobId.test(id))throw Error("Select a running job on a connected machine.");
  return query(route,log,id);
}

export async function inspect(route,previous){
  if(route.offline)return {...route,error:"Sign in to "+route.on};
  let jobs;
  try{jobs=parseJobs(await query(route,queue));}
  catch(e){return {...route,error:e.message};}
  const key=JSON.stringify([route.on,route.host,route.name]);
  const prior=previous.get(key)||[];
  previous.set(key,jobs);
  const ended=prior.filter(p=>jobId.test(p.id)&&!jobs.some(j=>j.id===p.id));
  const started=jobs.filter(j=>j.state==="RUNNING"&&prior.some(p=>p.id===j.id&&p.state==="PENDING"));
  const records=new Map();
  if(ended.length){
    try {
      const ids=ended.slice(0,32).map(j=>j.id).join(",");
      const data=await query(route,'sacct -n -P -X -o JobID,State,ExitCode,Elapsed -j "$1"',ids);
      for(const line of data.split("\n")){
        const [id,status,code,time]=line.split("|");
        if(status)records.set(id,status+" · exit "+code+" · "+time);
      }
    }catch{} // Accounting can be delayed. Do not infer success from disappearance.
  }
  const changes=ended.concat(started);
  const recent=[...ended.map(j=>({...j,result:records.get(j.id)||"Left queue · status unavailable"})),
    ...(previous.get("ended"+key)||[])].filter(j=>!jobs.some(row=>row.id===j.id)).slice(0,8);
  previous.set("ended"+key,recent);
  for(const j of changes.slice(0,4)){
    const result=started.includes(j)?"Running":records.get(j.id)||"Left queue · status unavailable";
    notify({title:route.name+" · Job "+j.id,body:j.name+" · "+result,action:{name:"workspace-tools.jobs"}});
  }
  if(changes.length>4)notify({title:route.name,body:String(changes.length-4)+" more job changes"});
  return {...route,jobs,recent};
}
