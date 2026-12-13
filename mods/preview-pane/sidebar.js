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
  // Ordinary clicks belong to Codex. The timer only controls button visibility.
  if(!detail) return {id,tab:f.tab,pathView};
  const start=p.scroll ? total-p.scroll.len : 0;
  const top=lines(id,Math.max(0,start),16);
  const missing=top[2]==="No preview available for this file";
  const state={id,tab:f.tab,pathView,missing};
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
  const now=sidebar(true);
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
export function poll(view,cx) {
  if(!window()?.visible || !view.codex || view.waiting) return;
  const label=sidebar() ? "Preview" : "";
  if(view.label!==label) { view.label=label; cx.notify(); }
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
  view.notice="Check the file type and path";
  cx.notify();
  cx.timer.after(2600,cx=>{view.notice="";cx.notify();});
}
