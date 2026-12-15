import { div, image } from "gpui-kit";
import { v_flex, v_virtual_list, VirtualListScrollHandle, Scrollbar } from "gpui-base";

// A page image is addressed by its digest. Keep the view bounded regardless of PDF length.
export class Pages {
  constructor(first, n, fetch) {
    this.handle=VirtualListScrollHandle.new();
    this.pages=new Map([[n,first]]);
    this.ratios=new Map([[n,first.height/first.width]]);
    this.first=first;
    this.fetch=fetch;
    this.move(n);
  }

  move(n) {
    this.visible={start:n-1,end:n};
    this.jump=n;
    this.handle.scroll_to_item(n-1,"top");
  }

  tick(doc,cx) {
    const {start,end}=this.visible;
    if(this.jump) {
      this.handle.scroll_to_item(this.jump-1,"top");
      this.jump=0;
      cx.notify();
      return;
    }
    const n=start+1;
    if(doc.page!==n){doc.page=n;cx.notify();}
    if(this.pending || doc.busy)return;
    const wanted=[];
    for(let i=n;i<=Math.min(end,n+7);i++)wanted.push(i);
    wanted.push(end+1,n-1);
    for(const i of this.pages.keys())if(!wanted.includes(i))this.pages.delete(i);
    const next=wanted.find(i=>i>=1 && i<=this.first.count && !this.pages.has(i));
    if(!next)return;
    this.pending=true;
    cx.spawn(async cx=>{
      try {
        const page=await this.fetch(next);
        if(doc.pages!==this)return;
        if(page.count!==this.first.count || page.version!==this.first.version) {
          doc.load(cx,Math.min(doc.page,page.count),true);
          return;
        }
        this.pages.set(next,page);
        this.ratios.set(next,page.height/page.width);
      }catch(e){this.pages.set(next,{error:String(e.message||e).slice(0,160)});}
      finally{this.pending=false;cx.notify();}
    });
  }

  render(width,avail,dark) {
    const name="pdf-pages";
    const heights=Array.from({length:this.first.count},(_,i)=>
      Math.max(48,Math.round(width*(this.ratios.get(i+1)||this.first.height/this.first.width)))+20);
    const list=v_virtual_list(name,heights.length,heights,i=>String(i),range=>{
      this.visible=range;
      const rows=[];
      for(let i=range.start;i<range.end;i++){
        const h=heights[i]-20, item=this.pages.get(i+1);
        rows.push(v_flex().w_full().h(heights[i]).pt(10).items_center()
          .child(v_flex().w(width).h(h).flex_none().bg("#ffffff").shadow_md()
            .justify_center().items_center().text_color("#536079")
            .child(item?.path?image(item.path).w(width).h(h):item?.error||"Page "+(i+1))));
      }
      return rows;
    }).track_scroll(this.handle).flex_1().min_h(0);
    return div().id("pdf-width").flex_1().min_h(0).overflow_x_scroll().bg(dark?"#17191e":"#eef0f3")
      .child(v_flex().relative().h_full().w_full().when(width>avail,e=>e.w(width+40))
        .child(list).child(Scrollbar.vertical(name).absolute().inset_0()));
  }
}
