import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import vm from "node:vm";

// The window, terminal rows, timers and key handling here are all synthetic.
const mods = process.env.READER_TEST_MODS || join(import.meta.dirname, "../mods");
const read = name => readFileSync(join(mods,name),"utf8").replace(/^import .*;\r?$/gm,"")
  .replace(/export default class Pane/, "this.Pane = class Pane").replace(/export /g,"");

function fixture(terminal_math) {
  const events=[], timers=[], handlers=new Map();
  let release, tick, current, shared, hover;
  const page={pane:"p1",tab:"tab1",terminal:"lab/t43",focused:true,program:{name:"Codex"}};
  let focused=page;
  const cx={stop_propagation(){},notify(){},timer:{
    every(ms,fn){tick=fn;}, after(ms,fn){timers.push(fn);}
  }};
  function el(){
    let id;
    const e=new Proxy({},{get:(_,name)=>(...args)=>{
      if(name==="id")id=args[0];
      if(name==="on_hover" && id==="pane-head-p1")hover=args[0];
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
    settings:()=>({terminal_math}),
    shared:k=>k==="terminal.math.showSource"?shared:"main-powr",setShared:(k,v)=>{shared=v;events.push([k,v]);}};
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
    hover(value){hover(value,cx);render();},
    math(){handlers.get("inline-math")({},cx);render();},
    direct(raw){return host.handleLink({link:{raw},source:{tab:page.tab,machine:"lab",cwd:"/project"}});}
  };
}

test("native math toggles source in place without opening the dock",()=>{
  const f=fixture(true);
  assert.ok(!f.handlers.has("preview-math"));
  f.math();
  f.math();
  assert.deepEqual(f.events,[["terminal.math.showSource",true],["terminal.math.showSource",false]]);
  const disabled=fixture(false);
  assert.ok(!disabled.handlers.has("inline-math") && !disabled.handlers.has("preview-math"));
  const stock=fixture();
  assert.ok(stock.handlers.has("preview-math") && !stock.handlers.has("inline-math"));
});

test("Codex keeps the math action available without invisible pane controls",()=>{
  const f=fixture(true);
  for (const hovered of [false,true,false]) {
    f.hover(hovered);
    assert.ok(f.handlers.has("inline-math"));
    for (const id of ["ph-r-p1","ph-d-p1","ph-z-p1","ph-x-p1"]) {
      assert.equal(f.handlers.has(id),hovered);
    }
  }
  assert.deepEqual(f.events,[]);
});

test("math reads only selected or visible rows and rejoins wrapped equations",()=>{
  const host={};
  vm.runInNewContext(read("preview-pane/sidebar.js"),host);
  const lines=['\\[old\\]', '\\[', 'W=\\mathcal F^{-1}', '\\left[U/G\\right]', '\\]', '其他 \\(x^2\\) and $y$', '$$z$$'];
  const rows=lines.map((s,i)=>({wrapped:i===2,cells:[...s].map(text=>({text,wide:text==='其'||text==='他'}))}));
  host.terminalRows=(_,from,n)=>({total:rows.length,rows:rows.slice(from,from+n)});
  const pane={scroll:{len:5,from_bottom:1}};
  assert.deepEqual([...host.selectedMath({},pane)],['W=\\mathcal F^{-1}\\left[U/G\\right]','x^2','y']);
  assert.deepEqual([...host.selectedMath({selection:{start:{row:5,col:11},end:{row:5,col:5}}},pane)],['x^2']);
  assert.deepEqual([...host.selectedMath({}, {scroll:{len:1,from_bottom:0}})],['z']);
});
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
