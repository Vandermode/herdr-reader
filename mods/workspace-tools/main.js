import { View, div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, Textarea, TextareaState, Editor, EditorState } from "gpui-base";
import { appHome, exec, props, run, theme, layout, checking, focused, machines, openOverlay, closeOverlay, notify, pickFolder, setShared, shared, nextCommand } from "herdr";
import { inspect, routes, readLog, machineState, counts, jobsTitle, resourceLabel } from "./jobs.js";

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

function barHeight(node){
  if(node?.id==="workspace-tools")return node.size?.px;
  for(const child of node?.children||[]){
    const px=barHeight(child);
    if(px!=null)return px;
  }
}

const clusterKey="workspace-tools.jobsCluster";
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
    const saved=localStorage.getItem("section");
    this.discover=this.bar && saved==null;
    this.tool=this.bar?(saved||""):p.tool||"transfer";
    this.cluster=p.cluster || (this.bar?localStorage.getItem("jobsCluster"):shared(clusterKey)) || "";
    this.jobs=[]; this.previous=new Map(); this.downloads=[]; this.items=[];
    this.on=p.on||machines().find(m=>m.name && focused()?.terminal?.startsWith(m.name+"/"))?.name
      ||machines().find(m=>m.name && m.layout==="ready")?.name||"";
    this.folder=localStorage.getItem("downloadFolder")||"";
    this.path=InputState.new({value:p.file||"/",placeholder:"Absolute path to remote file or folder"});
    this.draft=TextareaState.new({rows:8,placeholder:"Record a message, edit it here, then copy it."});
    if(checking())return;
    if(this.bar){
      // Palette overlays have their own localStorage, separate from the sidebar.
      if(this.cluster && shared(clusterKey)!==this.cluster)setShared(clusterKey,this.cluster);
      cx.spawn(async cx=>{
        for(;;){
          const action=await nextCommand();
          if(action==="dictate")dialog("voice");
          if(action==="jobs" || action.startsWith("jobs.")){
            const name=action.slice(5);
            if(name && !this.jobs.some(r=>r.name===name))continue;
            if(this.tool!=="jobs" || (name && this.selected()?.name!==name))
              this.switch(cx,"jobs",name||undefined);
            else this.queue(cx,this.selected()?.name);
          }
        }
      });
      if(this.tool && !(barHeight(layout())>38))this.sizeBar();
      this.queue(cx);
      this.transfers(cx);
      cx.timer.every(2500,cx=>{
        this.checkQueue(cx);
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
      if(this.tool==="jobs")this.queue(cx);
      if(this.tool==="transfer")this.transfers(cx);
      cx.timer.every(2000,cx=>{
        if(this.recording)this.signal(cx,"live");
        if(this.tool==="jobs")this.checkQueue(cx);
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

  sizeBar(previous){
    // The user can drag the shared jobs panel taller or shorter.
    if(previous==="jobs"){
      const height=barHeight(layout());
      if(height>38)localStorage.setItem("jobsHeight",String(height));
    }
    const saved=Number(localStorage.getItem("jobsHeight"));
    const jobsHeight=Number.isFinite(saved) && saved>38?saved:226;
    const px=this.tool==="jobs"?jobsHeight:this.tool?202:38;
    run("layout.resize",{id:"workspace-tools",px});
  }

  selected(){
    return this.jobs.find(r=>r.name===this.cluster) || this.jobs[0];
  }

  checkQueue(cx){
    // Refresh every cluster even while a different tab is visible.
    if(this.topology!==machineState() || Date.now()-this.checkedAt>=60000)this.queue(cx);
  }

  showQueues(cx){
    this.polling=this.monitors.some(m=>m.busy);
    this.jobs=this.monitors.filter(m=>m.route.host || (m.result && m.result.error!=="No Slurm"))
      .map(m=>({...(m.result||m.route),busy:m.busy}));
    cx.notify();
  }

  queue(cx,only){
    if(this.readingRoutes)return;
    this.readingRoutes=true;
    if(!only)this.topology=machineState();
    this.queueError="";
    this.polling=true;
    cx.notify();
    cx.spawn(async cx=>{
      let targets;
      try{
        targets=await routes();
      }catch(e){
        this.jobs=[];this.monitors=[];
        this.queueError=String(e.message||e).slice(0,160);
        this.polling=false;
        cx.notify();
        return;
      }finally{
        this.readingRoutes=false;
        if(!only)this.checkedAt=Date.now();
      }
      if(this.discover && targets.some(r=>r.host)){
        this.discover=false;
        this.tool="jobs";
        this.sizeBar();
      }
      // Preserve route order, but show each response as soon as it arrives.
      const last=this.monitors||[];
      this.monitors=targets.map(route=>{
        const existing=last.find(({route:r})=>r.name===route.name && r.on===route.on && r.host===route.host);
        if(existing)existing.route=route;
        return existing||{route};
      });
      const multiple=targets.filter(r=>r.host).length>1;
      const refresh=this.monitors.filter(m=>!m.busy && (!only || !m.result || m.route.name===only));
      for(const m of refresh)m.busy=true;
      this.showQueues(cx);
      await Promise.all(refresh.map(async m=>{
        const action=multiple?{name:"workspace-tools.jobs."+m.route.name,args:{}}:undefined;
        try{m.result=await inspect(m.route,this.previous,this.bar,action);}
        catch(e){m.result={...m.route,error:String(e.message||e).slice(0,160)};}
        m.busy=false;
        this.showQueues(cx);
      }));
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

  switch(cx,tool,cluster){
    if(this.session)return;
    const change=cluster!=null && this.selected()?.name!==cluster;
    if(cluster!=null){
      this.cluster=cluster;
      if(this.bar){
        localStorage.setItem("jobsCluster",cluster);
        if(change)setShared(clusterKey,cluster);
      }
    }
    this.discover=false;
    this.error="";
    const previous=this.tool;
    this.tool=this.bar && previous===tool && !change?"":tool;
    if(this.bar){
      localStorage.setItem("section",this.tool);
      if(previous!==this.tool)this.sizeBar(previous);
    }
    if(this.tool==="transfer")this.transfers(cx);
    if(this.tool==="jobs")this.checkQueue(cx);
    cx.notify();
  }

  header(){
    const current=this.selected();
    const multi=this.jobs.length>1;
    const tabs=(this.jobs.length?this.jobs:[null]).map(r=>{
      const {total,running,pending}=counts(r?[r]:[]);
      const name=multi?r.name:jobsTitle(this.jobs);
      const issue=this.queueError || r?.error;
      const tip=issue || (r?.name||name)+" · "+running+" running · "+pending+" pending";
      const suffix=issue?" !":r?.jobs && (multi||total)?" "+total:r?.busy?" …":"";
      return button(multi?"jobs-"+r.name:"jobs",name+suffix,cx=>this.switch(cx,"jobs",r?.name),
        this.tool==="jobs" && (!r || r===current),tip);
    });
    const count=this.downloads.filter(active).length;
    return h_flex().h(36).gap(2).items_center().flex_none()
      .child(h_flex().id("tool-tabs").flex_1().min_w(0).items_center().gap(2).overflow_x_scroll()
        .children(tabs)
        .child(button("transfers","Transfers"+(count?" "+count:""),cx=>this.switch(cx,"transfer"),this.tool==="transfer"))
        .child(button("voice","Dictate",cx=>this.bar?dialog("voice"):this.switch(cx,"voice"),this.tool==="voice")))
      .when(this.bar && this.tool==="transfer",e=>e.child(button("add","+",()=>dialog("transfer"),true,"New download")))
      .when(!this.bar,e=>e.child(button("done","Close",cx=>{
        if(this.recording)this.signal(cx,"cancel");
        closeOverlay(props().overlay);
      })));
  }

  scheduler(t){
    const r=this.selected();
    const busy=r?r.busy:this.polling;
    const issue=this.queueError || r?.error;
    const {total,running,pending,other}=counts(r?[r]:[]);
    const summary=total?running+" running  ·  "+pending+" pending"+(other?"  ·  "+other+" other":""):
      busy?"Checking queue…":issue?"Queue unavailable":r?.jobs?"No active jobs":"Slurm";
    return v_flex().flex_1().min_h(0).gap(4)
      .child(h_flex().flex_none().items_center().border_b(1).border_color(t.border).pb(4)
        .child(div().flex_1().pl(7).truncate().text_color(t.muted).child(summary))
        .when(this.bar,e=>e.child(button("expand","Expand",()=>dialog("jobs",{cluster:r?.name}),false,"Show the full queue")))
        .child(button("refresh",busy?"Checking…":"Refresh",cx=>this.queue(cx,r?.name),false,"Checks every minute and on reconnect")))
      .child(v_flex().id("queue-"+(r?.name||"empty")).flex_1().min_h(0).overflow_y_scrollbar().gap(2)
        .when(!!issue,e=>e.child(div().px(7).text_color(t.blocked).child(issue)))
        .when(!r && !busy && !issue,e=>e.child(div().px(7).text_color(t.muted)
          .child("No Slurm hosts found. Check your connection or configure a gateway in data/workspace-tools/routes.json.")))
        .when(!!r && this.jobs.length===1 && jobsTitle(this.jobs)==="Jobs",e=>e.child(div().px(7)
          .text_color(t.muted).child(r.name+" · "+total+" jobs")))
        .children([...(r?.jobs||[]),...(r?.recent||[])].map(j=>this.jobRow(r,j,t))));
  }

  jobRow(r,j,t){
    const active=!j.result && j.state==="RUNNING";
    const details=j.result || j.state+" · "+(j.state==="PENDING"?j.reason:j.elapsed);
    const allocation=resourceLabel(j);
    const models=j.models.map(m=>m.count+"× "+m.name);
    const tip=[r.name,j.name,details,j.partition,allocation,...models,"Open stdout"].join(" · ");
    return v_flex().id("job-"+r.name+"-"+j.id).py(5).pl(7).pr(13).gap(2).rounded(5).flex_none()
      .cursor_pointer().hover(s=>s.bg(t.hover)).tooltip(tip)
      .on_click(()=>dialog("log",{id:j.id,route:r.name}))
      .child(h_flex().gap(6).items_center()
        .child(div().size(6).rounded(3).flex_none().bg(active?t.done:j.result?t.dim:t.working))
        .child(div().flex_1().min_w(0).truncate().font_medium().child(j.name))
        .child(div().flex_none().text_color(t.muted).child("#"+j.id)))
      .child(h_flex().pl(12).gap(6).text_size(11).text_color(t.muted).items_center()
        .child(div().flex_1().min_w(0).truncate().child(details+" · "+j.partition))
        .child(div().max_w(this.bar?202:350).truncate().font_medium()
          .when(active && j.models.length>0,e=>e.text_color(t.foreground)).child(allocation)));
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
