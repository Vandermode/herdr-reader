// Inspect only the focused Codex screen. No shell, clipboard or server polling.
import { terminalRows,focused,run,window,panes,props,setShared } from "herdr";
function lines(id,start,n) {
  return (terminalRows(id,start,n)?.rows||[]).map(r=>{
    const s=r.cells.map(c=>c.text||" ").join("");
    const edge=s.lastIndexOf("│");
    return edge<0 ? "" : s.slice(edge+1).trim();
  });
}
function sidebar(detail=false) {
  const f=focused();
  if (!f?.terminal || f.pane!==props()?.pane) return null;
  const p=panes().find(p=>p.pane===f.pane);
  if(!p || !/codex/i.test(p.program?.name||"") || p.scroll?.from_bottom>0) return null;
  const id=f.terminal, total=terminalRows(id,0,0)?.total;
  if(!total || total<7) return null;
  const footer=lines(id,total-3,3).join(" ");
  const pathView=footer.includes("hide path") && footer.includes("copy path");
  if(!pathView && !footer.includes("show path")) return null;
  const start=p.scroll ? total-p.scroll.len : 0;
  const top=lines(id,Math.max(0,start),detail||pathView?16:3);
  const missing=top[2]==="No preview available for this file";
  const state={id,tab:f.tab,pathView,missing,header:top[0]};
  if(missing && !detail) return sidebar(true);
  if(missing || (pathView && top[2]==="File path")) {
    const parts=[];
    for(let i=4;i<top.length && top[i];i++) parts.push(top[i]);
    if(missing) {
      const index=parts.findIndex(s=>s.startsWith("in /"));
      if(index<=0) return state;
      const folder=parts.slice(index).join("").slice(3);
      if(!folder.endsWith("/")) return state;
      state.path=folder+parts.slice(0,index).join("");
    } else state.path=parts.join("");
  }
  return state;
}
const supported=/\.(pdf|md|markdown|png|jpe?g|gif|webp|svg|avif|tiff?|csv|tsv|txt|json|html?)$/i;
const focusedHere=s=>window()?.active && focused()?.terminal===s.id && focused()?.tab===s.tab;
function show(view,s,cx) {
  view.waiting=false;
  if(!focusedHere(s)) return;
  const file=s.path;
  if(!file?.startsWith("/") || /[\x00-\x1f]/.test(file) || !supported.test(file)) {
    explain(view,cx); return;
  }
  setShared("file-preview.current",{file,on:s.id.includes("/")?s.id.split("/")[0]:null,
    tab:s.tab,page:1,id:Date.now()});
  run("layout.show",{id:"document-preview"});
}
function dock(view,s,cx) {
  // Only collapse an actual Codex file panel. Never send Escape (interrupt).
  if(!focusedHere(s)) { view.waiting=false; return; }
  const now=sidebar();
  if(!now || now.pathView || (s.missing && now.path!==s.path)) {show(view,s,cx);return;}
  run("terminal.send_key",{terminal:s.id,keys:"ctrl-x"});
  let tries=0;
  const check=cx=>{
    if(!focusedHere(s)){view.waiting=false;return;}
    const n=terminalRows(s.id,0,0)?.total||0;
    const text=(terminalRows(s.id,Math.max(0,n-36),36)?.rows||[]).map(r=>r.cells.map(c=>c.text||" ").join("")).join("\n");
    if(/s\s+Hide sidebar/.test(text) && text.includes("Esc cancel") && text.includes("Sidebar")){
      run("terminal.send_key",{terminal:s.id,keys:"s"});
    } else if(++tries<9) {cx.timer.after(70,check);return;}
    show(view,s,cx);
  };
  cx.timer.after(80,check);
}
export function observe(view,event,cx){
  const b=event.bounds, pos=event.position;
  if(!view.codex || view.waiting || !b || pos.x<b.x || pos.x>=b.x+b.width || pos.y<b.y+b.height)return;
  const clicked=focused()?.terminal;
  const old=view.currentHeader;
  // Only promote a newly opened, supported file tab following a terminal click.
  for(const delay of [140,380,780])cx.timer.after(delay,cx=>{
    if(view.waiting || !view.codex || !window()?.active || clicked!==focused()?.terminal)return;
    const s=sidebar();
    if(!s || s.pathView || !s.header || old===s.header || !s.header.split("×").some(t=>supported.test(t.trim())))return;
    if(view.promoted===s.header)return;
    view.promoted=s.header;
    preview(view,cx);
  });
}
export function poll(view,cx) {
  if(!window()?.visible || !view.codex || view.waiting) return;
  const s=sidebar();
  view.currentHeader=s?.header;
  const label=s ? "右侧预览" : "";
  if(view.label!==label) { view.label=label; cx.notify(); }
  if(!s) {view.last=""; view.promoted="";return;}
  if(s.pathView) return;
  const file=s.missing && /\.pdf$/i.test(s.path||"") ? s.path : "";
  if(file && file!==view.last && window()?.active) {
    view.last=file;
    preview(view,cx);
  } else if(!file) view.last="";
}
export function preview(view,cx) {
  if(view.waiting) return;
  const s=sidebar(true);
  if(!s || !focusedHere(s)) return;
  view.waiting=true;
  if(s.pathView){
    if(!s.path){view.waiting=false;explain(view,cx);return;}
    run("terminal.send_key",{terminal:s.id,keys:"p"});
    cx.timer.after(150,cx=>dock(view,s,cx)); return;
  }
  if(s.path){dock(view,s,cx);return;}
  run("terminal.send_key",{terminal:s.id,keys:"p"});
  let attempts=0;
  const check=cx=>{
    if(!focusedHere(s)){view.waiting=false;return;}
    const next=sidebar(true);
    if(next?.id===s.id && next.pathView && next.path) {
      run("terminal.send_key",{terminal:s.id,keys:"p"});
      if(!next.path || !supported.test(next.path)){view.waiting=false;explain(view,cx);return;}
      cx.timer.after(130,cx=>dock(view,next,cx));
    } else if(++attempts<12) cx.timer.after(90,check);
    else { view.waiting=false; explain(view,cx); }
  };
  cx.timer.after(100,check);
}
function explain(view,cx) {
  view.notice="请检查文件类型或路径";
  cx.notify();
  cx.timer.after(2600,cx=>{view.notice="";cx.notify();});
}
