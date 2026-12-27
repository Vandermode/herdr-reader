import { appHome, exec, machines, notify, readTextFile } from "herdr";

// One RPC per cluster. A zero width avoids truncating array ranges or typed GPU entries.
const fields=["JobID","Name","State","TimeUsed","ReasonList","Partition",
  "ArrayJobID","ArrayTaskID","NumCPUs","tres-alloc"];
const queue="command -v squeue >/dev/null || exit 127; squeue --me -h -O '"+
  fields.map(f=>f+":0").join("|,")+"'";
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

export function machineState(){
  return JSON.stringify(machines().map(m=>[m.name,m.layout]));
}

export function counts(groups){
  const rows=groups.flatMap(r=>r.jobs||[]);
  const running=rows.filter(j=>j.state==="RUNNING").length;
  const pending=rows.filter(j=>j.state==="PENDING").length;
  const other=rows.length-running-pending;
  return {total:rows.length,running,pending,other};
}

export function jobsTitle(groups){
  const configured=groups.filter(r=>r.host);
  const only=configured.length===1 && !groups.some(r=>!r.host && r.jobs?.length);
  return only && configured[0].name.length<=12 ? configured[0].name+" Jobs" : "Jobs";
}

// Opt in per cluster. Local SSH uses this computer's config. The key path belongs to the gateway.
export async function routes(){
  const known=machines(), active=known.filter(m=>m.layout==="ready");
  const direct=active.map(m=>({name:m.name||"Local",on:m.name}));
  let data;
  // appHome belongs to the desktop, including Windows with a WSL Core
  // and macOS profiles stored outside the user's home directory.
  try {data=await readTextFile(appHome()+"/data/workspace-tools/routes.json");}
  catch {throw Error("Cannot read data/workspace-tools/routes.json");}
  if(data==null)return direct;
  let configured;
  try{configured=JSON.parse(data.replace(/^\uFEFF/,""));}catch{}
  if(!Array.isArray(configured))throw Error("Invalid data/workspace-tools/routes.json");
  const extra=[];
  for(const r of configured){
    if(!r || typeof r.name!=="string" || typeof r.host!=="string" || !/^[\w.-]{1,60}$/.test(r.name) ||
       !/^[\w][\w.-]*(?:@[\w][\w.-]*)?$/.test(r.host) || (r.key && (typeof r.key!=="string" || !/^\/[\w./-]+$/.test(r.key))) ||
       (r.preferLocalSSH!==undefined && typeof r.preferLocalSSH!=="boolean") ||
       !r.on || typeof r.on!=="string")throw Error("Invalid scheduler route");
    const gateway=known.find(m=>m.name===r.on);
    const localReady=r.preferLocalSSH===true && active.some(m=>m.name===null);
    const gatewayReady=gateway?.layout==="ready";
    extra.push({...r,localReady,gatewayReady,offline:!localReady && !gatewayReady,
      connecting:gateway?.layout==="loading"});
  }
  return [...extra,...direct];
}

const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
function output(res){
  if(res.code!==0)throw Error(res.code===127?"No Slurm":res.stderr.trim().split("\n").pop()?.slice(0,140)||"Unavailable");
  return res.stdout;
}

async function query(r,script,...args){
  const shell=["-c",script,"jobs",...args];
  if(!r.host)return output(await exec("sh",shell,{on:r.on,timeout:15000}));
  const cmd=["sh",...shell].map(quote).join(" ");
  const flags=["-T","-o","BatchMode=yes","-o","ConnectTimeout=6",
    "-o","StrictHostKeyChecking=yes","-o","ClearAllForwardings=yes"];
  // One route owns the queue, accounting and logs even if the connection changes.
  if(r.localReady){
    let local;
    try{
      local=await exec("ssh",[...flags,"-a","-x",r.host,cmd],{on:null,timeout:15000});
    }catch(e){
      if(!r.gatewayReady)throw e;
    }
    // Only retry a transport failure. Never retry an empty queue, a scheduler
    // error, or a rejected server identity through a different machine.
    if(local && (local.code!==255 || !r.gatewayReady ||
       /host key verification failed|host identification has changed|offending .* key|host key .*changed/i.test(local.stderr))){
      return output(local);
    }
  }
  return output(await exec("ssh",[...flags,...(r.key?["-i",r.key]:[]),r.host,cmd],
    {on:r.on,timeout:15000}));
}

// Slurm reports a GPU total as well as per-model entries for the same devices.
function resources(tres="",cpus=""){
  let gpu,typed=0,cpu=/^\d+$/.test(cpus)?Number(cpus):null,mem="";
  const models=[];
  for(const entry of tres.split(",")){
    const [key,value]=entry.split("=");
    if(key==="mem" && /^\d+(?:\.\d+)?[KMGTPE]?[iB]*$/i.test(value))mem=value;
    if(!/^\d+$/.test(value))continue;
    if(key==="cpu")cpu=Number(value);
    if(key==="gres/gpu")gpu=Number(value);
    if(key.startsWith("gres/gpu:") && Number(value)>0){
      typed+=Number(value);
      models.push({name:key.slice(9),count:Number(value)});
    }
  }
  // A missing TRES field is unknown. A CPU allocation without GPUs is CPU-only.
  if(gpu==null)gpu=typed || (/(?:^|,)cpu=\d+/.test(tres)?0:null);
  return {cpu,gpu,mem,models};
}

function gpuName(raw){
  // Keep the full scheduler model in the tooltip, including the card's VRAM.
  return raw.replace(/^(?:nvidia[_-])?(?:tesla[_-])?/i,"")
    .replace(/[_-]\d+gb(?:[_-]hbm\w*)?$/i,"").replaceAll("_"," ").toUpperCase();
}

export function resourceLabel({state,cpu,gpu,models,mem}){
  const request=state==="PENDING"?"Req. ":"";
  const typed=models.reduce((sum,m)=>sum+m.count,0);
  const cards=models.map(m=>m.count+"× "+gpuName(m.name));
  if(typed && typed<gpu)cards.push((gpu-typed)+"× GPU");
  const devices=typed && typed<=gpu?cards.join(" + "):"GPU "+(gpu??"—");
  return request+devices+" · CPU "+(cpu??"—")+(mem?" · "+mem+" RAM":"");
}

export function parseJobs(text){
  const rows=[];
  for(const line of text.trim().split("\n")){
    const parts=line.split("|");
    // Job names can contain the delimiter. The remaining fields have fixed positions.
    if(parts.length>fields.length)parts.splice(1,parts.length-fields.length+1,
      parts.slice(1,parts.length-fields.length+2).join("|"));
    const [raw,name,state,elapsed,reason,partition,array,task,cpus,tres]=parts;
    let id=raw;
    if(/^\d+$/.test(array) && task && task!=="N/A"){
      if(/^\d+$/.test(task))id=array+"_"+task;
      else if(/^\[?[\d,:%-]+\]?$/.test(task))id=array+"_["+task.replace(/[\[\]]/g,"")+"]";
    }
    if(!/^\d+(?:_(?:\d+|\[[\d,:%-]+\]))?$/.test(id)||!partition)continue;
    rows.push({id,name,state,elapsed,reason,partition,...resources(tres,cpus)});
  }
  return rows.sort((a,b)=>Number(b.state==="RUNNING")-Number(a.state==="RUNNING"));
}

export async function readLog(name,id){
  const route=(await routes()).find(r=>r.name===name);
  if(!route || route.offline || !jobId.test(id))throw Error("Select a running job on a connected machine.");
  return query(route,log,id);
}

const openJobs={name:"mod.open",args:{name:"workspace-tools"}};
export async function inspect(route,previous,announce=true,action=openJobs){
  if(route.offline)return {...route,error:route.connecting?"Connecting to "+route.on:route.on+" is offline"};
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
      const data=await query(route,'sacct -n -P -X -o JobID,State,ExitCode,Elapsed,AllocTRES -j "$1"',ids);
      for(const line of data.split("\n")){
        const [id,status,code,time,tres]=line.split("|");
        if(status)records.set(id,{result:status+" · exit "+code+" · "+time,tres});
      }
    }catch{} // Accounting can be delayed. Do not infer success from disappearance.
  }
  const changes=ended.concat(started);
  const finished=ended.map(j=>{
    const record=records.get(j.id);
    // A short job can finish between polls. Prefer actual accounting over its last request.
    const actual=j.state==="PENDING" && record?.tres?resources(record.tres):null;
    const allocated=actual?.cpu>0?{...actual,state:"ENDED"}:{};
    return {...j,...allocated,result:record?.result||"Left queue · status unavailable"};
  });
  const recent=[...finished,...(previous.get("ended"+key)||[])]
    .filter(j=>!jobs.some(row=>row.id===j.id)).slice(0,8);
  previous.set("ended"+key,recent);
  if(announce)for(const j of changes.slice(0,4)){
    const result=started.includes(j)?"Running":records.get(j.id)?.result||"Left queue · status unavailable";
    notify({title:route.name+" · Job "+j.id,body:j.name+" · "+result,action});
  }
  if(announce && changes.length>4)notify({title:route.name,body:String(changes.length-4)+" more job changes",action});
  return {...route,jobs,recent};
}
