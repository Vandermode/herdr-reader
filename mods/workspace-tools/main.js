import { View, div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, Textarea, TextareaState, Editor, EditorState } from "gpui-base";
import { appHome, exec, props, run, theme, checking, focused, machines, openOverlay, closeOverlay, notify, pickFolder, setShared, shared, nextCommand } from "herdr";
import { inspect, routes, readLog } from "./jobs.js";

async function helper(name,args,timeout=15000){
  let home=appHome();
  if(/^[a-z]:/i.test(home)){
    const r=await exec("/usr/bin/wslpath",["-u",home.replaceAll("\\","/")]);
    if(r.code!==0 || !r.stdout.startsWith("/"))throw Error("WSL is unavailable");
    home=r.stdout.trim();
  }
  const r=await exec("python3",["-I",home+"/mods/workspace-tools/"+name+".py",...args],{timeout});
  if(r.code!==0)throw Error(r.stderr.trim().split("\n").pop()?.slice(0,180)||"Operation failed.");
  return r.stdout.trim();
}

const readable=n=>n>=1073741824?(n/1073741824).toFixed(2)+" GiB":n>=1048576?(n/1048576).toFixed(1)+" MiB":Math.ceil(n/1024)+" KiB";
const active=j=>["Checking","Downloading"].includes(j.status);
function progress(j){
  if(j.error)return j.error;
  if(!j.total || j.status==="Completed")return j.status;
  const speed=j.speed&&active(j)?" · "+readable(j.speed)+"/s · "+Math.ceil((j.total-j.done)/j.speed)+"s":"";
  return j.status+" "+Math.floor(100*j.done/j.total)+"% · "+readable(j.total)+speed;
}

const dialog=(tool,options={})=>openOverlay({mod:"workspace-tools",kind:"dialog",width:640,height:500,props:{tool,...options}});
function button(id,label,action,selected=false,tip=""){
  const t=theme();
  return div().id(id).flex_none().px(7).py(4).rounded(5).cursor_pointer()
    .text_color(selected?t.accent:t.foreground).when(selected,e=>e.bg(t.accent+"16"))
    .hover(s=>s.bg(t.hover)).when(!!tip,e=>e.tooltip(tip))
    .on_click((_e,cx)=>action(cx)).child(label);
}

export default class Tools extends View {
  init(_p,cx){
    const p=props()||{};
    this.bar=!!p.sidebar;
    this.tool=this.bar?(localStorage.getItem("section")||""):p.tool||"transfer";
    this.jobs=[]; this.previous=new Map(); this.downloads=[]; this.items=[];
    this.on=p.on||machines().find(m=>m.name && focused()?.terminal?.startsWith(m.name+"/"))?.name
      ||machines().find(m=>m.name && m.layout==="ready")?.name||"";
    this.folder=localStorage.getItem("downloadFolder")||"";
    this.path=InputState.new({value:p.file||"/",placeholder:"Absolute path to remote file or folder"});
    this.draft=TextareaState.new({rows:8,placeholder:"Record a message, edit it here, then copy it."});
    if(checking())return;
    if(this.bar){
      cx.spawn(async cx=>{
        for(;;){
          const action=await nextCommand();
          if(action==="dictate")dialog("voice");
          if(action==="jobs" && this.tool!=="jobs")this.switch(cx,"jobs");
        }
      });
      if(this.tool)run("layout.resize",{id:"workspace-tools",px:202});
      this.queue(cx);
      this.transfers(cx);
      cx.timer.every(60000,cx=>this.queue(cx));
      cx.timer.every(2500,cx=>{
        if(this.downloads.some(active) || this.tool==="transfer" || this.last!==shared("workspace-tools.changed")){
          this.last=shared("workspace-tools.changed");this.transfers(cx);
        }
      });
    }else if(this.tool==="log"){
      this.job=p;
      this.log=EditorState.new({readonly:true,soft_wrap:true,line_numbers:false,value:"Loading log..."});
      this.refreshLog(cx);
      cx.timer.every(7000,cx=>{if(!this.paused)this.refreshLog(cx);});
    }else{
      this.transfers(cx);
      cx.timer.every(2000,cx=>{
        if(this.recording)this.signal(cx,"live");
        if(this.tool==="transfer" && this.downloads.some(active))this.transfers(cx);
      });
    }
  }

  task(cx,fn){
    this.error="";
    cx.spawn(async cx=>{
      try{await fn(cx);}
      catch(e){this.error=String(e.message||e).slice(0,200);}
      finally{cx.notify();}
    });
  }

  queue(cx){
    if(this.polling)return;
    this.polling=true;
    this.task(cx,async()=>{
      try{
        const results=await Promise.all((await routes()).map(r=>inspect(r,this.previous)));
        this.jobs=results.filter(r=>r.error!=="No Slurm");
      }finally{this.polling=false;}
    });
  }

  refreshLog(cx){
    if(this.loading)return;
    this.loading=true;
    this.task(cx,async()=>{
      try{
        const text=await readLog(this.job.route,this.job.id);
        if(this.paused || this.log.value()===text)return;
        this.log.set_value(text);
        this.log.set_selected_range({start:text.length,end:text.length});
      }finally{this.loading=false;}
    });
  }

  transfers(cx){
    if(this.listing)return;
    this.listing=true;
    this.task(cx,async()=>{
      try{
        const next=JSON.parse(await helper("transfer",["list"]));
        if(this.bar){
          for(const j of next){
            if(["Completed","Failed"].includes(j.status) && localStorage.getItem("seen:"+j.id)!==j.status){
              notify({title:"Download "+j.status.toLowerCase(),body:j.file.split("/").pop(),level:j.status==="Failed"?"error":"success"});
              localStorage.setItem("seen:"+j.id,j.status);
            }
          }
        }
        this.downloads=next;
      }finally{this.listing=false;}
    });
  }

  action(cx,args){
    if(this.changing)return;
    this.changing=true;
    this.task(cx,async cx=>{
      try{
        await helper("transfer",args);
        setShared("workspace-tools.changed",Date.now());
        this.transfers(cx);
        if(args[0]==="start")this.browsing=false;
      }finally{this.changing=false;}
    });
  }

  selectFolder(cx){
    this.task(cx,async()=>{
      const dir=await pickFolder({prompt:"Choose a download folder"});
      if(dir){this.folder=dir;localStorage.setItem("downloadFolder",dir);}
    });
  }

  browse(cx,dir){
    if(!this.on || !dir.startsWith("/")){this.error="Select a machine and enter an absolute folder path.";cx.notify();return;}
    this.path.set_value(dir);
    const on=this.on;
    this.browsing=true;this.items=[];this.base=dir;
    this.task(cx,async()=>{
      const items=JSON.parse(await helper("transfer",["browse",on,dir]));
      if(on===this.on && this.base===dir)this.items=items;
    });
  }

  record(cx){
    if(this.session)return;
    this.session=String(Date.now());
    this.recording=true;
    this.task(cx,async()=>{
      try{
        const text=await helper("voice",["record",this.session],195000);
        if(text)this.draft.set_value([this.draft.value(),text].filter(Boolean).join(" "));
      }finally{this.recording=false;this.session=null;}
    });
    cx.notify();
  }

  signal(cx,mode){
    const id=this.session;
    if(mode!=="live"){this.recording=false;cx.notify();}
    this.task(cx,()=>helper("voice",[mode,id]));
  }

  switch(cx,tool){
    if(this.session)return;
    this.error="";
    this.tool=this.bar && this.tool===tool?"":tool;
    if(this.bar){
      localStorage.setItem("section",this.tool);
      run("layout.resize",{id:"workspace-tools",px:this.tool?202:38});
    }
    if(this.tool==="transfer")this.transfers(cx);
    if(this.tool==="jobs"){
      if(this.bar)this.queue(cx);
      else this.task(cx,async()=>{this.jobs=await Promise.all((await routes()).map(r=>inspect(r,new Map())));});
    }
    cx.notify();
  }

  header(){
    const n=this.jobs.reduce((sum,r)=>sum+(r.jobs?.length||0),0);
    const count=this.downloads.filter(active).length;
    return h_flex().h(36).gap(2).items_center().flex_none()
      .child(button("jobs","Jobs"+(n?" "+n:""),cx=>this.switch(cx,"jobs"),this.tool==="jobs"))
      .child(button("transfers","Transfers"+(count?" "+count:""),cx=>this.switch(cx,"transfer"),this.tool==="transfer"))
      .child(button("voice","Dictate",cx=>this.bar?dialog("voice"):this.switch(cx,"voice"),this.tool==="voice"))
      .child(div().flex_1())
      .when(this.bar && this.tool==="transfer",e=>e.child(button("add","+",()=>dialog("transfer"),true,"New download")))
      .when(!this.bar,e=>e.child(button("done","Close",cx=>{
        if(this.recording)this.signal(cx,"cancel");
        closeOverlay(props().overlay);
      })));
  }

  scheduler(t){
    return v_flex().id("queue").flex_1().min_h(0).overflow_y_scroll().gap(5)
      .child(h_flex().items_center().child(button("refresh","Refresh",cx=>this.queue(cx)))
        .child(div().text_color(t.muted).child(this.polling?"Checking...":this.bar?"Updates every minute":"Slurm")))
      .when(!this.jobs.length,e=>e.child("No connected Slurm hosts"))
      .children(this.jobs.map((r,i)=>v_flex().gap(3).flex_none()
        .child(div().text_color(t.muted).truncate().child(r.name+" · "+(r.error || r.jobs?.length+" jobs")))
        .children([...(r.jobs||[]),...(r.recent||[])].map(j=>v_flex().id("job-"+i+"-"+j.id).py(4).px(6).rounded(5)
          .cursor_pointer().hover(s=>s.bg(t.hover)).tooltip(j.partition+" · Open stdout")
          .on_click(()=>dialog("log",{id:j.id,route:r.name}))
          .child(div().truncate().child(j.id+" · "+j.name))
          .child(div().text_color(j.state==="RUNNING"?t.working:t.muted).truncate()
            .child(j.result||j.state+" · "+(j.state==="PENDING"?j.reason:j.elapsed)))))));
  }

  downloadsView(t){
    const hosts=machines().filter(m=>m.name);
    return v_flex().flex_1().min_h(0).gap(7)
      .when(!this.bar,e=>e.child(h_flex().gap(4).items_center().overflow_x_scroll().id("hosts")
        .child("Source").when(!hosts.length,b=>b.child("Connect a remote machine first"))
        .children(hosts.map((m,i)=>button("host"+i,m.name+(m.layout==="ready"?"":" (offline)"),
          cx=>{this.on=m.name;this.path.set_value("/");this.browsing=false;this.error="";cx.notify();},this.on===m.name))))
        .child(h_flex().items_center().gap(5).child(Input.new(this.path).flex_1())
          .child(button("browse","Browse",cx=>this.browse(cx,this.path.value()))))
        .child(h_flex().gap(6).items_center()
          .child(button("folder","Save to...",cx=>this.selectFolder(cx)))
          .child(div().flex_1().truncate().text_color(t.muted).child(this.folder||"Choose a local folder"))
          .child(button("start","Download",cx=>{
            if(!this.on || !this.folder || this.path.value()==="/"){this.error="Choose a source and destination.";cx.notify();return;}
            this.action(cx,["start",this.on,this.path.value(),this.folder]);
          },true))))
      .when(this.browsing,e=>e.child(v_flex().id("remote-files").h(128).overflow_y_scroll().gap(2)
        .child(h_flex().child(button("parent","Up",cx=>this.browse(cx,this.base.split("/").slice(0,-1).join("/")||"/")))
          .child(button("hide-browser","Close browser",cx=>{this.browsing=false;cx.notify();}))
          .child(this.items.length===300?"First 300 entries":""))
        .children(this.items.map(([name,dir],i)=>button("item-"+i,(dir?"Folder   ":"File   ")+name,cx=>{
          const path=this.base.replace(/\/$/,"")+"/"+name;
          if(dir)this.browse(cx,path);else{this.path.set_value(path);this.browsing=false;cx.notify();}
        })))))
      .child(v_flex().id("downloads").flex_1().min_h(0).overflow_y_scroll().gap(6)
        .when(!this.downloads.length,e=>e.child(div().text_color(t.muted).child("No downloads yet")))
        .children(this.downloads.map(j=>v_flex().gap(2).flex_none()
          .child(h_flex().items_center().child(div().flex_1().truncate().child(j.file.split("/").pop()))
            .child(button("act"+j.id,active(j)?"Pause":j.status==="Completed"?"Show":"Resume",
              cx=>this.action(cx,[active(j)?"pause":j.status==="Completed"?"show":"resume",j.id]),true))
            .when(!active(j),e=>e.child(button("hide"+j.id,"×",cx=>this.action(cx,["hide",j.id]),false,"Hide transfer"))))
          .child(div().truncate().text_color(j.error?t.blocked:t.muted).tooltip(j.dest+" · "+progress(j)).child(progress(j))))));
  }

  voiceView(t){
    return v_flex().flex_1().gap(12).py(10)
      .child(div().font_semibold().child("Local dictation"))
      .child(div().text_color(t.muted).child("Whisper · 60 seconds per recording · Nothing is sent automatically"))
      .child(Textarea.new(this.draft).flex_1())
      .child(h_flex().gap(8).items_center()
        .child(button("record",this.recording?"Stop and transcribe":this.session?"Transcribing...":"Record",
          cx=>this.recording?this.signal(cx,"stop"):this.record(cx),true))
        .when(this.recording,e=>e.child(button("cancel","Cancel",cx=>this.signal(cx,"cancel"))))
        .child(div().flex_1())
        .child(button("copy","Copy draft",cx=>{if(this.draft.value()){cx.write_to_clipboard(this.draft.value());notify({title:"Draft copied"});}},true)));
  }

  render(){
    const t=theme();
    return v_flex().size_full().min_h(0).min_w(0).px(this.bar?8:17).py(this.bar?0:10).gap(4)
      .text_color(t.foreground).text_size(12).bg(t.surface)
      .child(this.tool==="log"?h_flex().items_center().child(div().flex_1().child(this.job.route+" · "+this.job.id+" · stdout"))
        .child(button("pause",this.paused?"Follow":"Pause",cx=>{this.paused=!this.paused;cx.notify();}))
        .child(button("close","Close",()=>closeOverlay(props().overlay))):this.header())
      .when(!!this.error,e=>e.child(div().text_color(t.blocked).child(this.error)))
      .when(this.tool==="jobs",e=>e.child(this.scheduler(t)))
      .when(this.tool==="transfer",e=>e.child(this.downloadsView(t)))
      .when(this.tool==="voice",e=>e.child(this.voiceView(t)))
      .when(this.tool==="log",e=>e.child(Editor.new(this.log).flex_1().min_h(0)));
  }
}
