import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState } from "gpui-base";
import { appHome, exec, props, readTextFile, settings, theme, shared, setShared, focused, run, layout, openOverlay, window } from "herdr";
import { Pages } from "./pages.js";
import { language, mark, snapshot } from "./source.js";
import Reader from "./reader.js";

// Herdr keeps appHome on Windows. Local exec runs in its WSL distribution.
async function helper(name) {
  const root = appHome();
  if (!/^[a-z]:[\\/]/i.test(root)) return root + "/mods/file-preview/" + name;
  const r = await exec("/usr/bin/wslpath", ["-u", root.replaceAll("\\", "/")]);
  if (r.code !== 0 || !r.stdout.startsWith("/")) throw Error("Cannot locate Reader in WSL.");
  return r.stdout.trim() + "/mods/file-preview/" + name;
}

// CSV/TSV, including quoted delimiters, doubled quotes and embedded newlines.
function table(text, sep) {
  const rows = [];
  let row = [], field = "", quoted = false;
  text = text.replace(/^\uFEFF/,"").replace(/\r\n?/g,"\n");
  for(let i=0;i<text.length;i++) {
    const c=text[i];
    if(c==='"' && (quoted || !field)) {
      if(quoted && text[i+1]==='"') { field+='"'; i++; }
      else quoted=!quoted;
    } else if(!quoted && (c===sep || c==="\n")) {
      row.push(field); field="";
      if(row.length>48) return null;
      if(c==="\n") { rows.push(row); row=[]; }
    } else field+=c;
  }
  if(row.length || field) rows.push([...row,field]);
  return rows.length && !quoted && row.length<48 ? rows : null;
}

class Document extends View {
  init(options,cx) {
    const p=options || {};
    this.file=p.file || ""; this.on=p.on || null;
    this.pdf=/\.pdf$/i.test(this.file);
    this.html=/\.html?$/i.test(this.file);
    this.page=this.pdf ? p.page || 1 : 1;
    this.zoom=1; this.fit=true; this.width=800; this.height=650;
    this.error=""; this.busy=false;
    this.line=p.line || 0; this.last=p.end || this.line;
    this.log=/\.(log|out|err)$/i.test(this.file);
    this.follow=this.log && !this.line;
    this.wrap=true;
    this.embedded=/\.(md|markdown|png|jpe?g|gif|webp|svg|avif|tiff?)$/i.test(this.file);
    this.code=!this.embedded && !this.pdf && !this.html && !/\.[ct]sv$/i.test(this.file);
    if(this.embedded)this.read(cx);
    else if(this.file)this.load(cx,this.page);
    if(this.pdf)cx.timer.every(180,cx=>{if(window()?.visible)this.pages?.tick(this,cx);});
    if(!/\.(md|markdown)$/i.test(this.file)){
      cx.timer.every(this.log?3000:6500,cx=>{if(window()?.visible)this.watch(cx);});
      if(!this.code)this.watch(cx,true);
    }
  }

  watch(cx,initial=false) {
    if(this.checking || (this.busy && !initial) || this.paused)return;
    if(this.code){this.load(cx,1,false,true);return;}
    this.checking=true;
    cx.spawn(async cx=>{
      try {
        const {stamp}=await snapshot(this,"stat");
        if(this.stamp && stamp!==this.stamp && !this.busy){
          if(this.reader)this.read(cx);else this.load(cx,this.pdf?1:this.page);
        }
        this.stamp=stamp;
      }catch{}finally{this.checking=false;}
    });
  }

  async pdfPage(page,refresh=false){
    const result=await exec("node",[await helper("page.mjs"),this.on||"",this.file,String(page),
      refresh?"refresh":"preview"],{timeout:60000});
    if(result.code!==0)throw Error(result.stderr.trim()||"PDF preview failed");
    return JSON.parse(result.stdout);
  }

  async source(cx,refresh) {
    const {text,stamp,size}=await snapshot(this,this.follow?"tail":"head",refresh?"":this.stamp);
    if(!refresh && this.stamp===stamp)return;
    const keep=this.editor?.selected_range()||{start:0,end:0};
    if(this.editor)this.editor.set_value(text);
    else this.editor=EditorState.new({readonly:true,value:text,language:language(this.file),line_numbers:true,
      font_family:settings().font_family,font_size:13,soft_wrap:this.wrap});
    const editor=this.editor;
    this.stamp=stamp;
    this.limit=this.follow && size>262144?"Last 256 KiB":!this.follow && size>1048576?"First 1 MiB":"";
    const pos=this.line?mark(text,this.line,this.last):null;
    this.excerpt=this.line?(pos?"L"+this.line+"   "+text.slice(pos.start,pos.end).split("\n")[0].slice(0,200):"Line outside preview"):"";
    const end=text.length;
    const target=pos || (this.follow?{start:end,end}:{start:Math.min(keep.start,end),end:Math.min(keep.end,end)});
    editor.set_selected_range(target);
    if(pos || this.follow)cx.timer.after(100,cx=>{
      if(this.editor===editor && this.stamp===stamp){editor.set_selected_range(target);cx.notify();}
    });
  }

  read(cx,refresh=false) {
    this.reader?.release();
    this.reader=cx.new(Reader,{file:this.file,on:this.on,embedded:true,refresh});
    cx.notify();
  }

  load(cx,page,refresh=false,quiet=false) {
    if(this.busy) return;
    const before=this.stamp, oldError=this.error;
    this.busy=true; if(!quiet)cx.notify();
    cx.spawn(async cx=>{
      try {
        if(this.pdf) {
          this.media=await this.pdfPage(page,refresh);
          this.count=this.media.count;
          this.pages=new Pages(this.media,page,n=>this.pdfPage(n));
        } else if(this.code) {
          await this.source(cx,refresh);
        } else {
          const text=await readTextFile(this.file,{on:this.on});
          if(text===null) throw Error("Cannot read the file. Check the path, permissions and 1 MiB text limit.");
          this.text=text;
          this.rows=/\.[ct]sv$/i.test(this.file) ? table(text,/\.tsv$/i.test(this.file) ? "\t" : ",") : null;
          this.count=this.rows ? Math.max(1,Math.ceil((this.rows.length-1)/40)) : 1;
          page=Math.min(page,this.count);
          this.editor?.release();
          this.editor=EditorState.new({readonly:true,value:text,language:this.file.split(".").pop(),
            font_family:settings().font_family,font_size:13,soft_wrap:!this.rows && !this.html});
        }
        this.error=""; this.page=page;
      } catch(e) {
        if(this.pdf){this.media=null;this.pages=null;}
        this.error=String(e.message || e).slice(0,360);
      }
      finally { this.busy=false; if(!quiet || before!==this.stamp || oldError!==this.error)cx.notify(); }
    });
  }

  local(cx) {
    if(this.opening)return;
    this.opening=true; this.openError=""; cx.notify();
    cx.spawn(async cx=>{
      try {
        const result=await exec("node",[await helper("local.mjs"),this.on||"",this.file],{timeout:300000});
        if(result.code!==0) throw Error(result.stderr.trim()||"Cannot open locally");
        this.localPath=result.stdout.trim();
      }catch(e){ this.openError=String(e.message||e).slice(0,260); }
      finally{ this.opening=false; cx.notify(); }
    });
  }

  grid(t) {
    const rows=[this.rows[0],...this.rows.slice(1+(this.page-1)*40,1+this.page*40)];
    const widths=Array.from({length:Math.max(...rows.map(r=>r.length))},(_,j)=>
      Math.max(86,Math.min(350,22+Math.max(...rows.map(r=>(r[j]||"").replace(/[^\x00-\x7f]/g,"xx").length))*8)));
    return div().id("grid"+this.page).flex_1().min_h(0).overflow_scroll().child(
      v_flex().w(widths.reduce((x,y)=>x+y,0)).children(rows.map((r,i)=>
        h_flex().flex_none().bg(!i?t.selected:i%2?t.surface:t.background).children(widths.map((w,j)=>
          div().id("cell-"+i+"-"+j).flex_none().w(w).px(10).py(8).truncate().text_size(13)
            .when(i===0,el=>el.font_semibold()).cursor_pointer().hover(s=>s.bg(t.hover))
            .on_click((_e,cx)=>cx.write_to_clipboard(r[j]||"")).child(r[j]||""))))));
  }

  render(cx) {
    const t=theme(), m=this.media, narrow=this.width<480;
    const file=this.file.split("/").pop(), ext=file.split(".").pop().toUpperCase();
    const icon=(name,size=16)=>svg("mods/file-preview/"+name+".svg").size(size).flex_none();
    const button=(id,tip,action,active=false,disabled=false,label="")=>h_flex().id(id).h(28)
      .when(!label,e=>e.w(28)).when(!!label,e=>e.px(10)).gap(5).items_center().justify_center().flex_none()
      .rounded(7).bg(active?t.accent+"17":"#00000000").text_color(disabled?t.dim:active?t.accent:t.foreground)
      .when(!disabled,el=>el.cursor_pointer().tooltip(tip).hover(s=>s.bg(active?t.accent+"28":t.hover).text_color(t.accent))
        .on_click((_e,cx)=>action(cx)))
      .child(icon(id)).when(!!label,e=>e.child(label));
    const sep=()=>div().w(1).h(15).mx(5).bg(t.border);
    const move=(cx,n)=>{if(this.pdf){this.pages.move(n);this.page=n;cx.notify();} else { this.page=n; cx.notify(); }};
    const avail=Math.max(100,this.width-40);
    const width=m && this.fit ? Math.min(avail,Math.max(110,this.height-164)*m.width/m.height) : avail*this.zoom;
    const scale=(cx,factor)=>{this.zoom=factor===1?1:Math.max(.05,Math.min(4,width/avail*factor));this.fit=false;cx.notify();};
    const close=()=>{if(props()?.docked){setShared("file-preview.current",null);run("layout.hide",{id:"document-preview"});}else run("pane.close");};
    const reload=cx=>{this.openError=""; if(this.reader)this.read(cx,true);else this.load(cx,this.page,true);};
    const label=this.opening?"Opening…":"Open locally";
    const source=this.on?this.on:"This computer";
    return v_flex().size_full().min_h(0).min_w(0).bg(t.surface).text_color(t.foreground).text_size(12.5)
      .on_size_change((s,cx)=>{if(s.width!==this.rawWidth || s.height!==this.rawHeight){this.rawWidth=s.width;this.rawHeight=s.height;this.width=s.width/(settings().zoom || 1);this.height=s.height/(settings().zoom || 1);cx.notify();}})
      .child(h_flex().h(60).px(15).gap(7).flex_none().items_center().border_b(1).border_color(t.border)
        .child(h_flex().size(34).rounded(9).items_center().justify_center().flex_none()
          .bg(this.pdf?"#e8574515":t.accent+"14").text_color(this.pdf?"#de5445":t.accent).child(icon("file",20)))
        .child(v_flex().flex_1().min_w(0).gap(3).pl(3).child(div().text_size(13.5).font_semibold().truncate().child(file))
          .child(div().text_size(11).text_color(t.muted).truncate().child(ext+"   ·   "+source)))
        .when(!!this.on,e=>e.child(div().id("download").px(7).py(5).rounded(6).cursor_pointer().text_color(t.accent)
          .hover(s=>s.bg(t.hover)).tooltip("Download file or folder")
          .on_click(()=>openOverlay({mod:"workspace-tools",kind:"dialog",width:630,height:480,props:{tool:"transfer",on:this.on,file:this.file}}))
          .child(narrow?"\u2193":"Download")))
        .when(!this.code || /\.(txt|json)$/i.test(file),e=>e.child(button("open",this.html && this.on?"Open a static copy with local images and CSS":this.on?"Open a local copy. Edits stay on this computer.":"Open in the default application",cx=>this.local(cx),true,this.opening,label)))
        .when(!narrow,e=>e.child(button("reload","Reload file",reload,false,this.busy)))
        .child(button("close","Close preview",close)))
      .when(this.code,e=>e.child(h_flex().h(32).px(12).gap(12).items_center().flex_none().text_color(t.muted)
        .child(div().flex_1().truncate().child(this.excerpt||"Read only"))
        .child(this.limit||"")
        .when(this.log,b=>b.child(div().id("follow").cursor_pointer().text_color(t.accent)
          .on_click((_e,cx)=>{if(this.busy)return;this.follow=!this.follow;this.line=0;this.paused=!this.follow;
            if(this.follow)this.load(cx,1,true);cx.notify();}).child(this.follow?"Pause":"Follow tail")))
        .child(div().id("wrap").cursor_pointer().text_color(t.accent)
          .on_click((_e,cx)=>{this.wrap=!this.wrap;this.editor?.set_soft_wrap(this.wrap);cx.notify();})
          .child(this.wrap?"Unwrap":"Wrap"))))
      .when(Boolean(m||this.rows),el=>el.child(h_flex().px(narrow?6:13).h(41).flex_none().gap(2).items_center().border_b(1).border_color(t.border)
        .when(this.count>1,b=>b.child(button("prev","Previous page",cx=>move(cx,this.page-1),false,this.busy||this.page===1)))
        .child(div().px(6).text_color(t.muted).child(this.busy?"Loading…":this.page+" / "+this.count))
        .when(this.count>1,b=>b.child(button("next","Next page",cx=>move(cx,this.page+1),false,this.busy||this.page===this.count)))
        .child(div().flex_1())
        .when(Boolean(m),b=>b.child(button("minus","Zoom out",cx=>scale(cx,.8)))
          .child(div().w(41).text_center().child(Math.round(width/avail*100)+"%"))
          .child(button("plus","Zoom in",cx=>scale(cx,1.25))).child(sep())
          .child(button("fit","Fit page",cx=>{this.fit=true;cx.notify();},this.fit))
          .child(button("width","Fit width",cx=>scale(cx,1),!this.fit&&this.zoom===1)))
        .when(Boolean(this.rows),b=>b.child(div().id("raw").cursor_pointer().px(9).py(5).rounded(6).text_color(t.accent)
          .hover(s=>s.bg(t.hover)).on_click((_e,cx)=>{this.raw=!this.raw;cx.notify();}).child(this.raw?"Table":"Source")))))
      .when(Boolean(this.openError||this.error),e=>e.child(div().px(15).py(10).text_color(t.blocked).child(this.openError||this.error)))
      .child(m ? this.pages.render(width,avail,settings().dark)
        : this.reader ? div().flex_1().min_h(0).child(this.reader)
        : this.rows && !this.raw ? this.grid(t) : this.editor ? Editor.new(this.editor).flex_1().min_h(0)
        : v_flex().flex_1().justify_center().items_center().gap(10).text_color(t.muted)
          .child(icon("file",28)).child(this.busy?"Loading document…":"Preview unavailable")
          .when(!this.busy,b=>b.child(button("reload","Reload file",reload,true,false,"Retry"))))
      .child(h_flex().flex_none().h(35).px(12).gap(6).items_center().bg(t.surface).border_t(1).border_color(t.border)
        .text_color(t.muted).text_size(11)
        .child(div().flex_1().min_w(0).truncate().child(this.copied?"Path copied":this.file))
        .child(button("copy","Copy source path",cx=>{cx.write_to_clipboard(this.file);this.copied=true;cx.notify();
          cx.timer.after(1600,cx=>{this.copied=false;cx.notify();});}))
        .when(narrow,e=>e.child(button("reload","Refresh",reload,false,this.busy))));
  }
}

class MathPreview extends View {
  init(p) { this.items=p.math; this.width=580; }
  render(){
    const t=theme();
    return v_flex().size_full().min_w(0).min_h(0).bg(t.surface).text_color(t.foreground)
      .on_size_change((s,cx)=>{if(this.raw!==s.width){this.raw=s.width;this.width=s.width/(settings().zoom||1);cx.notify();}})
      .child(h_flex().h(52).px(16).gap(9).flex_none().items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().text_size(14).child("Equations"))
        .child(div().flex_1().text_color(t.muted).text_size(12).child(String(this.items.length)))
        .child(div().id("math-close").p(6).cursor_pointer().tooltip("Close preview")
          .on_click(()=>{setShared("file-preview.current",null);run("layout.hide",{id:"document-preview"});})
          .child(svg("mods/file-preview/close.svg").size(16))))
      .child(v_flex().id("equations").flex_1().min_h(0).overflow_scroll().px(14).py(6).gap(8)
        .children(this.items.map((b,i)=>{
          const w=Math.min(b.width/2,Math.max(100,this.width-50));
          const valid=b.type==="image" && /^data\/md-viewer\/media\/[a-f0-9]{64}\.png$/.test(b.path);
          return v_flex().flex_none().py(12).gap(5).border_b(1).border_color(t.border)
            .child(div().text_size(11).text_color(t.muted).child("("+String(i+1)+")"))
            .child(valid ? image(b.path).w(w).h(w*b.height/b.width) :
              div().text_size(12).text_color(t.muted).child("Could not render this equation."));
        })));
  }
}

export default class Preview extends View {
  render(cx) {
    const opts=props()||{};
    const p=opts.docked ? shared("file-preview.current") : opts;
    const current=focused()?.tab;
    const valid=(p?.file || Array.isArray(p?.math)) && (!opts.docked || !p.tab || !current || current===p.tab);
    const key=valid ? (p.id||p.file) : null;
    if(key!==this.key && (valid || opts.docked)){
      this.key=key;
      cx.timer.after(10,cx=>{
        if(this.key!==key)return;
        this.doc?.release(); this.doc=null;
        if(valid) this.doc=cx.new(Array.isArray(p.math)?MathPreview:Document,p);
        else if(opts.docked)run("layout.hide",{id:"document-preview"});
        cx.notify();
      });
    }
    return this.doc && valid ? div().size_full().child(this.doc) : div();
  }
}
