// Inspect only the focused Codex screen. No clipboard or server polling.
import { terminalRows,focused,run,window,panes,props,setShared } from "herdr";
import { appHome, exec, settings } from "herdr";
import { mkdir, writeFile, unlink } from "fs/promises";

// Read only on an explicit click and before opening the dock reflows the grid.
// Rejoin soft wraps. Respect reverse selections and two-column CJK graphemes.
export function selectedMath(f,p) {
  const total=terminalRows(f.terminal,0,0)?.total || 0;
  if (!total) return [];
  const end=Math.max(0,total-(p.scroll?.from_bottom||0));
  let first={row:Math.max(0,end-Math.min(p.scroll?.len||128,128)),col:0};
  let last={row:end-1,col:Infinity};
  if(f.selection) {
    first=f.selection.start; last=f.selection.end;
    if(first.row>last.row || (first.row===last.row && first.col>last.col)) [first,last]=[last,first];
  }
  const rows=terminalRows(f.terminal,first.row,Math.min(128,last.row-first.row+1))?.rows || [];
  let text="";
  for(const [i,row] of rows.entries()){
    let col=0,line="";
    for(const c of row.cells) {
      const width=c.wide?2:1;
      if((i>0 || col+width>first.col) && (first.row+i<last.row || col<=last.col)) line+=c.text || " ";
      col+=width;
    }
    text+=row.wrapped?line:line.trimEnd()+"\n";
  }
  // Ignore shell dollars and escaped delimiters. Do not send terminal prose to the renderer.
  const pattern=/(?<!\\)(?:\\\[([\s\S]*?)\\\]|\\\(([\s\S]*?)\\\)|\$\$([\s\S]*?)\$\$|\$(?![\s$])([^$\n]+?)(?<![\s\\])\$(?!\d))/g;
  const found=[];
  for(const match of text.matchAll(pattern)) {
    const tex=match.slice(1).find(v=>v!==undefined).trim();
    if(tex && tex.length<=4096) found.push(tex);
    if(found.length===32) break;
  }
  return found;
}

export function previewMath(view,cx) {
  const f=focused(), p=panes().find(p=>p.pane===f?.pane);
  if(view.mathBusy || !f?.terminal || !p || p.pane!==props()?.pane || p.terminal!==f.terminal) return;
  const mathOnly=selectedMath(f,p);
  const notice=msg=>{
    view.mathNotice=msg; cx.notify();
    cx.timer.after(2600,cx=>{view.mathNotice="";cx.notify();});
  };
  if(!mathOnly.length){notice("No LaTeX in view");return;}
  view.mathBusy=true; view.mathNotice=""; cx.notify();
  cx.spawn(async cx=>{
    const name="/data/md-viewer/request-math-"+Date.now()+"-"+String(Math.random()).slice(2)+".json";
    const original=appHome();
    try {
      let root=original;
      if(/^[a-z]:[\\/]/i.test(root)){
        const path=await exec("wslpath",["-u",root.replaceAll("\\","/")]);
        if(path.code!==0 || !path.stdout.startsWith("/")) throw Error();
        root=path.stdout.trim();
      }
      await mkdir(original+"/data/md-viewer",{recursive:true});
      await writeFile(original+name,JSON.stringify({root,mathOnly,dark:settings().dark}));
      const result=await exec("node",[root+"/mods/reader/renderer/render.mjs",root+name],{timeout:45000});
      if(result.code!==0) throw Error();
      if(focused()?.terminal!==f.terminal || focused()?.tab!==f.tab || !window()?.active) return;
      // Shared state gets only generated asset references, never raw terminal content.
      setShared("file-preview.current",{math:JSON.parse(result.stdout),tab:f.tab,id:Date.now()});
      run("layout.show",{id:"document-preview"});
    } catch {notice("Math preview failed");}
    finally {try{await unlink(original+name);}catch{} view.mathBusy=false; cx.notify();}
  });
}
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
const supported=/\.(pdf|md|markdown|png|jpe?g|gif|webp|svg|avif|tiff?|csv|tsv|txt|json|html?|py|pyi|pyx|sh|bash|zsh|slurm|sbatch|pbs|c|h|cc|cpp|cxx|hh|hpp|cu|cuh|rs|go|java|kt|scala|swift|js|mjs|cjs|jsx|ts|tsx|mts|cts|jsonc|ya?ml|toml|ini|cfg|conf|lua|rb|pl|php|r|jl|m|sql|tex|bib|sty|cls|css|scss|xml|vue|svelte|proto|cmake|mk|diff|patch|log|out|err|ipynb|ps1|f90|dart|zig|mdx)$/i;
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
