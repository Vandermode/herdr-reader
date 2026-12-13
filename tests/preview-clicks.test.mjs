import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import vm from "node:vm";

// The window, terminal rows, timers and key handling here are all synthetic.
const mods = process.env.READER_TEST_MODS || join(import.meta.dirname, "../mods");
const read = name => readFileSync(join(mods,name),"utf8").replace(/^import .*;\r?$/gm,"")
  .replace(/export default class Pane/, "this.Pane = class Pane").replace(/export /g,"");

function fixture() {
  const events=[], timers=[], handlers=new Map();
  let release, tick, current, shared;
  const page={pane:"p1",tab:"tab1",terminal:"lab/t43",focused:true,program:{name:"Codex"}};
  let focused=page;
  const cx={stop_propagation(){},notify(){},timer:{
    every(ms,fn){tick=fn;}, after(ms,fn){timers.push(fn);}
  }};
  function el(){
    let id;
    const e=new Proxy({},{get:(_,name)=>(...args)=>{
      if(name==="id")id=args[0];
      if(name==="on_window_mouse_up")release=args[1];
      if(name==="on_click" && id)handlers.set(id,args[0]);
      if(name==="when" && args[0])args[1](e);
      return e;
    }});
    return e;
  }
  function rows(id,from,count) {
    assert.equal(id,page.terminal);
    const lines=Array(24).fill("");
    if(current) {
      lines[0]=current;
      lines[2]="No preview available for this file";
      lines[4]=current;
      lines[5]="in /project/";
      lines[23]="p show path";
    }
    if(events.at(-1)?.[1]?.keys==="ctrl-x")lines[20]="Sidebar   s Hide sidebar   Esc cancel";
    return {total:lines.length,rows:lines.slice(from,from+count).map(s=>({cells:[{text:"│"+s}]}))};
  }
  const host={View:class {},div:el,h_flex:el,svg:el,image:el,theme:()=>({accent:"#fff"}),
    panes:()=>[page],focused:()=>focused,props:()=>({pane:page.pane}),home:()=>"/home/test",
    window:()=>({visible:true,active:true}),terminalRows:rows,run:(cmd,args)=>events.push([cmd,args]),
    shared:()=>"main-powr",setShared:(k,v)=>{shared=v;events.push([k,v]);}};
  vm.runInNewContext(read("preview-pane/sidebar.js")+"\n"+read("preview-pane/main.js")+"\n"+read("file-preview/link.js"),host);
  const view=new host.Pane();
  view.init({},cx);
  const render=()=>{handlers.clear();view.render();};
  render();
  function flush() {
    let n=0;
    while(timers.length){assert.ok(++n<30);timers.shift()(cx);}
    tick(cx);render();
  }
  return {events,flush, handlers,selection:()=>shared,blur(){focused=null;},
    regular(file) {
      current=file;
      release?.({bounds:{x:0,y:0,width:500,height:30},position:{x:200,y:100}},cx);
      flush();
    },
    explicit(){handlers.get("preview")({},cx);},
    direct(raw){return host.handleLink({link:{raw},source:{tab:page.tab,machine:"lab",cwd:"/project"}});}
  };
}

test("plain clicks and subsequent polls leave Codex in control",()=>{
  const f=fixture();
  for(const file of ["native.png","crop.jpg","results.pdf","README.md","native.png"]){
    f.regular(file);f.flush();
    assert.deepEqual(f.events.map(e=>e[0]),[]);
    assert.ok(f.handlers.has("preview"));
  }
});
test("explicit Preview still transfers the selected file exactly once",()=>{
  const f=fixture();
  f.regular("native.png");f.explicit();f.flush();
  assert.deepEqual(f.events.map(e=>e[0]),["terminal.send_key","terminal.send_key","file-preview.current","layout.show"]);
  assert.equal(f.selection().file,"/project/native.png");
  assert.equal(f.selection().on,"lab");
});
test("direct file links reuse Reader without simulated keys",async()=>{
  const f=fixture();
  for(const path of ["images/native.png","notes.pdf#page=2"]){
    assert.equal(await f.direct(path),"handled");f.flush();
  }
  assert.deepEqual(f.events.map(e=>e[0]),["file-preview.current","layout.show","file-preview.current","layout.show"]);
  assert.equal(f.selection().page,2);
  assert.equal(f.selection().tab,"tab1");
});
test("leaving the pane during a manual preview cancels the deferred handoff",()=>{
  const f=fixture();
  f.regular("native.png");f.explicit();f.blur();f.flush();
  assert.equal(f.selection(),undefined);
  assert.deepEqual(f.events.map(e=>e[1].keys),["ctrl-x"]);
});
