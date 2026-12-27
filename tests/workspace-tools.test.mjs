import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, existsSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
const root=join(import.meta.dirname,"../mods");
const script=file=>readFileSync(join(root,file),"utf8").replace(/^import .*;\r?$/gm,"").replace(/export /g,"");
const unix={skip:process.platform==="win32"};
function fixture(t){
  const home=mkdtempSync(join(tmpdir(),"workspace-test-"));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  return home;
}

test("editor URLs and plain ranges remain in the single dock with UTF-16 line selection",async()=>{
  let p;
  const click=new Function("run","shared","setShared",script("file-preview/link.js")+";return handleLink")(
    action=>assert.equal(action,"layout.show"),()=>"main-powr",(_,v)=>{p=v;});
  for(const raw of ["vscode://file/a%20b.py:2-3","/a b.py#L2-L3","cursor://file/a%20b.py#L2-L3"]){
    assert.equal(await click({link:{raw},source:{machine:"m",tab:"t"}}),"handled");
    assert.deepEqual([p.file,p.line,p.end,p.on,p.tab],["/a b.py",2,3,"m","t"]);
  }
  const mark=new Function(script("file-preview/source.js")+";return mark")();
  const text="🌏\nB\nC\nD";
  const range=mark(text,2,3);
  assert.equal(text.slice(range.start,range.end),"B\nC");
  assert.equal(mark(text,12,14),null);
});

test("bounded unique path recovery skips ambiguous matches and repairs soft wraps",unix,async t=>{
  const cwd=fixture(t);
  let p;
  const click=new Function("run","shared","setShared","exec","terminalRows",script("file-preview/link.js")+";return handleLink")(
    ()=>{},()=>"main-powr",(_,v)=>{p=v;},(cmd,args)=>{
      const r=spawnSync(cmd,args,{encoding:"utf8"});return {code:r.status,stdout:r.stdout};
    },()=>({total:2,rows:[{wrapped:true,cells:[{text:"/work/long/"}]},{cells:[{text:"name.pdf"}]}]}));
  const open=raw=>click({link:{raw},source:{cwd,terminal:"t"}});
  await open("name.pdf");
  assert.equal(p.file,"/work/long/name.pdf");
  for(const dir of ["one","two"]){
    mkdirSync(join(cwd,dir));
    writeFileSync(join(cwd,dir,"foo.rs"),"");
    await open("foo.rs");
    assert.equal(p.file,join(cwd,dir==="one"?"one":"","foo.rs"));
  }
});

test("source polling is conditional, bounded and follows only the log tail",unix,async t=>{
  const file=join(fixture(t),"a $'file.log");
  const snapshot=new Function("exec",script("file-preview/source.js")+";return snapshot")((cmd,args)=>{
    const r=spawnSync(cmd,args,{encoding:"utf8",maxBuffer:2e6});return {code:r.status,stdout:r.stdout,stderr:r.stderr};
  });
  writeFileSync(file,"A".repeat(1200000)+"end");
  const first=await snapshot({file},"head");
  assert.equal(first.text.length,1048576);
  assert.equal((await snapshot({file},"head",first.stamp)).text,"");
  const tail=await snapshot({file},"tail");
  assert.equal(tail.text.length,262144);
  assert.ok(tail.text.endsWith("end"));
  writeFileSync(file,"updated");
  assert.equal((await snapshot({file},"head",first.stamp)).text,"updated");
});

test("PDF prefetch works around the visible range only and discards stale generations",async()=>{
  const Pages=new Function("VirtualListScrollHandle",script("file-preview/pages.js")+";return Pages")({new:()=>({scroll_to_item(){}})});
  const media={count:800,width:800,height:1000,version:"1"};
  const seen=[],doc={page:1},cx={notify(){},spawn:f=>{cx.pending=f(cx);}};
  const pages=doc.pages=new Pages(media,1,async n=>{seen.push(n);return media;});
  pages.tick(doc,cx);pages.tick(doc,cx);await cx.pending;
  assert.deepEqual(seen,[2]);
  pages.visible={start:499,end:501};
  for(let i=0;i<6;i++){pages.tick(doc,cx);await cx.pending;}
  assert.deepEqual(seen,[2,500,501,502,499]);
  assert.equal(pages.pages.has(1),false);
  assert.equal(doc.page,500);
  pages.visible={start:660,end:661};
  pages.tick(doc,cx);
  doc.pages=null;
  await cx.pending;
  assert.equal(pages.pages.has(661),false);
});

function scheduler({exec,notify=()=>{},machines,readTextFile=async()=>"[]",home="/app"}){
  return new Function("exec","notify","machines","appHome","readTextFile",script("workspace-tools/jobs.js")+
    ";return {routes,inspect,readLog,machineState,counts,jobsTitle,parseJobs,resourceLabel}")(exec,notify,machines,()=>home,readTextFile);
}

test("Slurm remains searchable when the sidebar is hidden and Downloads opens its own tool",()=>{
  const manifest=name=>JSON.parse(readFileSync(join(root,name,"mod.json"),"utf8"));
  const tools=manifest("workspace-tools"),files=manifest("file-preview");
  const jobs=tools.palette.find(p=>p.title==="Slurm Jobs");
  assert.match(jobs.words,/\borix\b/i);
  assert.equal(jobs.command,"mod.open");
  assert.equal(jobs.args.name,"workspace-tools");
  assert.equal(tools.overlay.props.tool,"jobs");
  const download=files.palette.find(p=>p.title==="Download from a machine");
  assert.equal(download.command,"mod.open");
  assert.equal(download.args.name,"file-preview");
  assert.deepEqual(files.overlay.layout.content,{mod:"workspace-tools",props:{tool:"transfer"}});
});

test("optional scheduler config distinguishes missing, malformed and unreadable files",async()=>{
  let data;
  const {routes}=scheduler({
    machines:()=>[{name:"lab",layout:"ready"}],
    readTextFile:async(file)=>{
      assert.equal(file,"/app/data/workspace-tools/routes.json");
      if(data instanceof Error)throw data;
      return data;
    }
  });
  data=null;
  assert.deepEqual(await routes(),[{name:"lab",on:"lab"}]);
  data=Error("permission denied");
  await assert.rejects(routes(),/Cannot read/);
  for(data of ["[", "{}", '[{"name":42,"host":"lab","on":"gateway"}]', '[{"name":"Compute","host":"-o","on":"lab"}]']){
    await assert.rejects(routes(),/Invalid/);
  }
});

test("routes are read on the desktop for both a macOS custom profile and Windows with a WSL Core",async()=>{
  for(const home of ["/private/var/tmp/Herdr Profile","C:\\Users\\example\\.config\\herdr-app"]){
    const {routes}=scheduler({home,machines:()=>[],readTextFile:async(path,options)=>{
      assert.equal(path,home+"/data/workspace-tools/routes.json");
      assert.equal(options,undefined);
      return '[{"name":"Cluster","on":"lab","host":"login.test"}]';
    }});
    assert.equal((await routes())[0].name,"Cluster");
  }
});

test("a configured cluster opens on first use, retries on connect and respects a manual collapse",async()=>{
  let layout="loading", reads=0, config='\uFEFF[{"on":"lab","host":"login.test","name":"ORIX"}]';
  const api=scheduler({
    machines:()=>[{name:"lab",layout}],readTextFile:async()=>config,
    exec:async(cmd)=>{
      if(cmd==="sh")return {code:127,stderr:""};
      reads++;
      return {code:0,stdout:""};
    }
  });
  const sizes=[],saved={};
  const Tools=new Function("View","run","localStorage","layout","routes","inspect","machineState",
    script("workspace-tools/main.js").replace("default class Tools","class Tools")+";return Tools")(
    class {},(_,a)=>sizes.push(a.px),{getItem:k=>saved[k],setItem:(k,v)=>{saved[k]=v;}},()=>null,api.routes,api.inspect,api.machineState);
  const view=Object.assign(new Tools(),{jobs:[],previous:new Map(),tool:"",discover:true,bar:true});
  const cx={notify(){},spawn:f=>{cx.pending=f(cx);}};
  view.queue(cx);await cx.pending;
  assert.equal(view.tool,"jobs");
  assert.equal(api.jobsTitle(view.jobs),"ORIX Jobs");
  assert.match(view.jobs[0].error,/Connecting/);
  assert.equal(reads,0);
  layout="ready";
  view.checkQueue(cx);view.checkQueue(cx);await cx.pending;
  assert.equal(reads,1);
  assert.deepEqual(view.jobs[0].jobs,[]);
  assert.equal(view.jobs.length,1);
  view.switch(cx,"jobs");
  assert.equal(saved.section,"");
  layout="unavailable";
  view.checkQueue(cx);await cx.pending;
  assert.match(view.jobs[0].error,/offline/);
  layout="ready";
  view.checkQueue(cx);await cx.pending;
  assert.equal(reads,2);
  assert.deepEqual(sizes,[226,38]);
  assert.equal(view.tool,"");
  config="{";
  view.queue(cx);await cx.pending;
  assert.match(view.queueError,/Invalid/);
  assert.equal(view.polling,false);
});

test("queue totals exclude recent jobs and do not mislabel multiple Slurm hosts",()=>{
  const {counts,jobsTitle}=scheduler({});
  const group={host:"login.test",name:"ORIX",jobs:[{state:"RUNNING"},{state:"PENDING"}],recent:[{id:"87"}]};
  assert.equal(jobsTitle([group]),"ORIX Jobs");
  const groups=[group,{name:"lab",jobs:[{state:"COMPLETING"}]}];
  assert.equal(jobsTitle(groups),"Jobs");
  assert.deepEqual(counts(groups),{total:3,running:1,pending:1,other:1});
});

test("Slurm resource labels keep array identity and avoid counting typed GPUs twice",()=>{
  const {parseJobs,resourceLabel}=scheduler({});
  const jobs=parseJobs([
    "900|pending|PENDING|0:00|(Priority)|gpu|900|2-7%2|4|cpu=4,mem=28G,gres/gpu:a100=1",
    "812|train|fold|RUNNING|2:31|node|gpu|801|0|5|cpu=6,mem=90G,gres/gpu=2,gres/gpu:nvidia_h100_80gb_hbm3=2",
    "810|cpu-only|RUNNING|0:01|node|batch|810|N/A|8|cpu=8,mem=4G,billing=8",
    "811|missing|RUNNING|0:01|node|other|811|N/A|2|N/A"
  ].join("\n"));
  assert.deepEqual(jobs.map(j=>j.id),["801_0","810","811","900_[2-7%2]"]);
  assert.equal(jobs[0].name,"train|fold");
  assert.deepEqual(jobs[0].models,[{name:"nvidia_h100_80gb_hbm3",count:2}]);
  assert.deepEqual(jobs.map(resourceLabel),[
    "2× H100 · CPU 6 · 90G RAM","GPU 0 · CPU 8 · 4G RAM","GPU — · CPU 2","Req. 1× A100 · CPU 4 · 28G RAM"
  ]);
});

test("local SSH is opt-in and only transport errors retry through the configured gateway",async()=>{
  let code=255,stderr="connection refused";
  const calls=[];
  const api=scheduler({machines:()=>[{name:null,layout:"ready"},{name:"lab",layout:"ready"}],
    readTextFile:async()=>JSON.stringify([{name:"one",on:"lab",host:"one.test",preferLocalSSH:true,key:"/lab/key"},
                                        {name:"two",on:"lab",host:"two.test"}]),
    exec:async(cmd,args,{on})=>{
      calls.push(on);
      assert.equal(cmd,"ssh");
      assert.ok(args.includes("StrictHostKeyChecking=yes"));
      assert.equal(args.includes("-i"),on==="lab" && args.includes("one.test"));
      if(on===null)return {code,stderr,stdout:""};
      return {code:0,stdout:""};
    }});
  const [one,two]=await api.routes();
  await api.inspect(one,new Map());
  await api.inspect(two,new Map());
  assert.deepEqual(calls.splice(0),[null,"lab","lab"]);
  stderr="Host key verification failed.";
  assert.match((await api.inspect(one,new Map())).error,/verification failed/);
  code=0;
  await api.inspect(one,new Map());
  assert.deepEqual(calls,[null,null]);
});

test("cluster tabs switch from cache, isolate failures and refresh only the selected host",async()=>{
  const calls=[],saved={};
  let fail=false,release;
  const slow=new Promise(r=>{release=r;});
  const api=scheduler({machines:()=>[],readTextFile:async()=>"[]"});
  const routes=async()=>[{name:"East",on:"lab",host:"east.test"},{name:"West",on:"lab",host:"west.test"}];
  const inspect=async (r,previous,announce,action)=>{
    assert.equal(action.name,"workspace-tools.jobs."+r.name);
    calls.push(r.name);
    if(r.name==="East")await slow;
    if(fail && r.name==="West")return {...r,error:"offline"};
    return {...r,jobs:[{id:"17",state:r.name==="East"?"RUNNING":"PENDING"}]};
  };
  const shared={},sizes=[];
  const Tools=new Function("View","run","localStorage","layout","routes","inspect","machineState","setShared",
    script("workspace-tools/main.js").replace("default class Tools","class Tools")+";return Tools")(
    class {},(_,a)=>sizes.push(a.px),{getItem:k=>saved[k],setItem:(k,v)=>{saved[k]=v;}},
    ()=>({children:[{id:"workspace-tools",size:{px:278}}]}),routes,inspect,api.machineState,(k,v)=>{shared[k]=v;});
  const v=Object.assign(new Tools(),{bar:true,tool:"jobs",jobs:[],previous:new Map()});
  const cx={notify(){},spawn:fn=>{cx.pending=fn(cx);}};
  v.queue(cx);
  const initial=cx.pending;
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(v.selected().busy,true);
  v.switch(cx,"jobs","West");
  assert.equal(v.selected().jobs[0].state,"PENDING");
  assert.equal(v.selected().busy,false);
  assert.deepEqual(saved,{section:"jobs",jobsCluster:"West"});
  assert.equal(shared["workspace-tools.jobsCluster"],"West");
  release();await initial;
  assert.equal(v.selected().name,"West");
  v.switch(cx,"jobs","East");
  assert.equal(v.selected().jobs[0].state,"RUNNING");
  v.switch(cx,"jobs","West");
  assert.deepEqual(calls,["East","West"]);
  fail=true;
  v.queue(cx,v.selected().name);await cx.pending;
  assert.deepEqual(calls,["East","West","West"]);
  assert.equal(v.selected().error,"offline");
  assert.equal(v.jobs[0].jobs[0].state,"RUNNING");
  v.switch(cx,"jobs","West");
  assert.equal(v.tool,"");
  assert.deepEqual(sizes,[38]); // Switching between clusters never resized the panel.
  v.switch(cx,"jobs","East");
  assert.deepEqual(sizes,[38,278]);
  v.checkedAt-=61000;
  v.checkQueue(cx);await cx.pending;
  assert.deepEqual(calls.slice(-2),["East","West"]);
});

test("Slurm accounts for an array task that finishes between queue polls",async()=>{
  const notices=[],route={name:"East",on:"lab"},previous=new Map();
  let rows="54|train|PENDING|0:00|(Priority)|gpu|51|3|4|cpu=4,gres/gpu=1";
  const api=scheduler({notify:n=>notices.push(n),exec:(cmd,args)=>{
    if(args.join(" ").includes("sacct")){
      assert.match(args.join(" "),/AllocTRES/);
      return {code:0,stdout:"51_3|COMPLETED|0:0|0:23|cpu=6,mem=32G,gres/gpu=1,gres/gpu:nvidia_h200=1"};
    }
    return {code:0,stdout:rows};
  }});
  await api.inspect(route,previous);
  rows="";
  const action={name:"workspace-tools.jobs.East",args:{}};
  const panel=await api.inspect(route,previous,true,action);
  assert.equal(api.resourceLabel(panel.recent[0]),"1× H200 · CPU 6 · 32G RAM");
  assert.equal(notices[0].action.name,action.name);
});

test("Slurm state transitions skip failed probes, use accounting and only allow numeric log targets",async()=>{
  const calls=[], notices=[];
  let rows="18|model|PENDING|0:00|Priority|gpu\n19|test|RUNNING|1:00|node|cpu";
  const {inspect,readLog}=scheduler({
    exec:(cmd,args,opts)=>{
      calls.push([cmd,args,opts]);
      return args.join(" ").includes("sacct")?{code:0,stdout:"19|COMPLETED|0:0|1:25\n"}:
        rows===null?{code:255,stderr:"offline"}:{code:0,stdout:rows};
    },notify:n=>notices.push(n),machines:()=>[{name:"gateway",layout:"ready"}]});
  const route={name:"compute",host:"user@compute",on:"gateway",key:"/home/user/key"};
  const state=new Map();
  assert.equal((await inspect(route,state)).jobs[0].id,"19");
  assert.equal(calls[0][0],"ssh");
  assert.ok(calls[0][1].includes("StrictHostKeyChecking=yes"));
  assert.equal(calls[0][2].on,"gateway");
  rows=null;
  await inspect(route,state);
  assert.equal(notices.length,0);
  rows="18|model|RUNNING|0:05|node|gpu";
  await inspect(route,state);
  assert.equal(notices.length,2);
  assert.match(notices[0].body,/COMPLETED.*0:0/);
  await inspect(route,state);
  assert.equal(notices.length,2);
  assert.equal(notices[0].action.name,"mod.open");
  const overlay=new Map();
  rows="42|model|PENDING|0:00|Resources|gpu";
  await inspect(route,overlay,false);
  rows="42|model|RUNNING|0:01|node|gpu";
  await inspect(route,overlay,false);
  assert.equal(notices.length,2);
  await assert.rejects(readLog("gateway","8;id"),/Select a running job/);
});

test("static HTML inlines local assets, ignores scripts, traversal, symlink escapes and web resources",unix,t=>{
  const home=fixture(t),dir=join(home,"page");
  mkdirSync(dir);
  writeFileSync(join(dir,"a.png"),"abc");
  writeFileSync(join(home,"private.png"),"secret");
  symlinkSync(join(home,"private.png"),join(dir,"bad.png"));
  writeFileSync(join(dir,"s.css"),"body{background:url(a.png)}");
  const file=join(dir,"index.html");
  writeFileSync(file,'<script>alert(1)</script><link rel="stylesheet" href="s.css"><img src="a.png" onerror="bad()"><img src="https://bad"><img src="../private.png"><img src="bad.png"><iframe src="file:///"></iframe>');
  const r=spawnSync("python3",["-I",join(root,"file-preview/static_html.py"),file],{encoding:"utf8"});
  assert.equal(r.status,0,r.stderr);
  assert.equal(r.stdout.match(/YWJj/g).length,2);
  assert.doesNotMatch(r.stdout,/script|onerror|iframe|https:|c2VjcmV0/);
  assert.match(r.stdout,/default-src 'none'/);
});

function transfer(t){
  const home=fixture(t);
  const bin=join(home,".local/bin"),dest=join(home,"out");
  mkdirSync(bin,{recursive:true});mkdirSync(dest);
  writeFileSync(join(bin,"hc"),[
    "#!/bin/sh","set -eu",
    'if [ "$1" = run ];then',
    '  test "$2 $3 $4 $5 $6" = "--bg --rm --no-parent --no-notify --" || exit 1',
    '  shift 6',
    '  echo started >> "$HOME/workers"',
    '  "$@" </dev/null >/dev/null 2>&1 &',
    '  exit 0',
    'fi',
    'test "$1" = exec && test "$2" = --on && test "$3" = lab && test "$4" = -- || exit 1',
    'shift 4','if [ "$5" = chunk ];then sleep .12;fi','exec "$@"'
  ].join("\n")+"\n",{mode:0o700});
  function invoke(...args){
    return spawnSync("python3",["-I",join(root,"workspace-tools/transfer.py"),...args],
      {encoding:"utf8",env:{...process.env,HOME:home}});
  }
  const call=(...args)=>{const r=invoke(...args);assert.equal(r.status,0,r.stderr);return r.stdout;};
  async function until(status){
    for(let i=0;i<150;i++){
      const j=JSON.parse(call("list"))[0];
      if(j.status===status)return j;
      if(j.status==="Failed")assert.fail(j.error);
      await wait(45);
    }
    assert.fail("Timeout waiting for "+status);
  }
  return {call,invoke,until,home,dest};
}

test("detached folder downloads pause and resume without clobbering an existing destination",unix,async t=>{
  const {call,invoke,until,home,dest}=transfer(t), dir=join(home,"my files");
  mkdirSync(dir);
  const bytes=Buffer.alloc(16*1024*1024+17,77);
  writeFileSync(join(dir,"weights.bin"),bytes);
  writeFileSync(join(dir,"empty"),"");
  assert.equal(JSON.parse(call("browse","lab",dir)).length,2);
  call("start","lab",dir,dest);
  const j=await until("Downloading");
  assert.equal(readFileSync(join(home,"workers"),"utf8"),"started\n");
  assert.notEqual(invoke("resume",j.id).status,0);
  for(let i=0;i<100 && !JSON.parse(call("list"))[0].done;i++)await wait(20);
  call("pause",j.id);
  const paused=await until("Paused");
  assert.ok(paused.done>0 && paused.done<bytes.length);
  assert.ok(!existsSync(join(dest,"my files")));
  call("resume",j.id);
  await until("Completed");
  assert.equal(readFileSync(join(home,"workers"),"utf8"),"started\nstarted\n");
  assert.deepEqual(readFileSync(join(dest,"my files/weights.bin")),bytes);
  assert.ok(existsSync(join(dest,"my files/empty")));
  assert.notEqual(invoke("start","lab",dir,dest).status,0);
});

test("failed Core launch is reported and cannot silently leave a checked-out transfer",unix,async t=>{
  const {call,invoke,until,home,dest}=transfer(t);
  const src=join(home,"weights");
  writeFileSync(src,"abc");
  writeFileSync(join(home,".local/bin/hc"),"#!/bin/sh\nexit 9\n");
  assert.notEqual(invoke("start","lab",src,dest).status,0);
  const state=await until("Failed");
  assert.match(state.error,/Core/);
  assert.ok(!existsSync(join(dest,"weights")));
  assert.equal(JSON.parse(call("list")).length,1);
});

test("a changed source cannot be resumed into a mixed file",unix,async t=>{
  const {call,until,home,dest}=transfer(t), file=join(home,"weights");
  writeFileSync(file,Buffer.alloc(16*1024*1024));
  call("start","lab",file,dest);
  const j=await until("Downloading");
  call("pause",j.id);
  await until("Paused");
  writeFileSync(file,"different bytes");
  call("resume",j.id);
  assert.match((await until("Failed")).error,/changed/);
  assert.ok(!existsSync(join(dest,"weights")));
});
