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

test("Slurm state transitions skip failed probes, use accounting and only allow numeric log targets",async()=>{
  const calls=[], notices=[];
  let rows="18|model|PENDING|0:00|Priority|gpu\n19|test|RUNNING|1:00|node|cpu";
  const {inspect,readLog}=new Function("exec","notify","machines",script("workspace-tools/jobs.js")+";return {inspect,readLog}")(
    (cmd,args,opts)=>{
      calls.push([cmd,args,opts]);
      return args.join(" ").includes("sacct")?{code:0,stdout:"19|COMPLETED|0:0|1:25\n"}:
        rows===null?{code:255,stderr:"offline"}:{code:0,stdout:rows};
    },n=>notices.push(n),()=>[{name:"gateway",layout:"ready"}]);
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
  await assert.rejects(readLog("gateway","8;id"));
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
