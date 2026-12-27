"use strict";

function waitFor(promise, signal) {
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const abort=()=>reject(signal.reason);
    signal.addEventListener("abort",abort,{once:true});
    promise.then(resolve,reject).finally(()=>signal.removeEventListener("abort",abort));
  });
}

// The startup scan, file events and all open panels share one writer. A search
// can stop waiting for an automatic scan without cancelling it for everyone.
class BackgroundIndex {
  constructor(index,settings,embedder,notify,delay=2500,retry=60000) {
    this.index=index;
    this.settings=settings;
    this.embedder=embedder;
    this.notify=notify;
    this.delay=delay;
    this.retry=retry;
    this.state={label:settings.background?"Waiting for vault":"Automatic indexing off"};
    this.generation=0;
    this.ready=false;
  }
  publish(label,info={}) {
    if (this.closed) return;
    this.state={label,...info};
    this.notify(this.state);
  }
  start() {
    if (this.closed) return;
    this.ready=true;
    this.schedule();
  }
  schedule(delay=this.delay) {
    if (!this.ready || this.closed || this.clearing || !this.settings.background) return;
    window.clearTimeout(this.timer); this.timer=null;
    if (this.active) return;
    if (delay===this.delay) {
      this.firstChange??=Date.now();
      delay=Math.min(delay,Math.max(0,this.firstChange+15000-Date.now()));
      this.publish("Index update queued");
    }
    this.timer=window.setTimeout(()=>{
      this.timer=null;
      this.firstChange=null;
      if (this.settings.background && !this.closed && !this.active && !this.clearing)
        this.begin(true,false).promise.catch(()=>{});
    },delay);
  }
  changed(file,oldPath) {
    if (this.closed) return;
    if (file.extension && !this.index.reader.supports(file) && !oldPath) return;
    if (file.extension) this.index.modified(file.path);
    if (oldPath) this.index.modified(oldPath);
    this.generation++;
    this.schedule();
  }
  reconfigure() {
    window.clearTimeout(this.timer); this.timer=null;
    this.firstChange=null;
    this.generation++;
    this.active?.controller.abort();
    if (!this.settings.background) this.publish("Automatic indexing off");
    else this.schedule();
  }
  begin(background,retry) {
    window.clearTimeout(this.timer); this.timer=null;
    this.firstChange=null;
    const controller=new AbortController();
    const signal=controller.signal;
    const generation=this.generation;
    const job={controller,background};
    this.active=job;
    this.publish("Checking local embeddings…",{busy:true});
    job.promise=Promise.resolve().then(async()=>{
      signal.throwIfAborted();
      const {ollama,embedding,exclusions}=this.settings;
      const model=await this.embedder(ollama,embedding,signal);
      signal.throwIfAborted();
      const records=await this.index.update(model,exclusions,signal,(n,total,part,count,unit)=>{
        const detail=count ? " · "+(unit==="page"?"page ":"passage ")+part+"/"+count : "";
        this.publish("Indexing "+n+" / "+total+detail,{busy:true,n,total});
      },retry,background);
      signal.throwIfAborted();
      const stats={files:0,passages:0,issues:[]};
      for (const r of records) {
        const n=r.rangeCount ?? r.ranges.length;
        if (n) stats.files++;
        stats.passages+=n;
        if (r.issue) stats.issues.push({path:r.path,issue:r.issue});
      }
      this.publish("Indexed "+stats.files+" files · "+stats.passages+" passages",stats);
      return {id:model.id,records:background?null:records};
    }).catch(err=>{
      if (signal.aborted) {
        this.publish(this.settings.background?"Indexing stopped":"Automatic indexing off");
      } else {
        job.failed=true;
        this.publish(this.settings.background?"Index paused · retrying":"Index unavailable",{error:err.message});
      }
      throw err;
    }).finally(()=>{
      this.active=null;
      if (generation!==this.generation || signal.aborted) this.schedule();
      else if (job.failed) this.schedule(this.retry);
    });
    return job;
  }
  async ensure(signal,retry=false) {
    signal.throwIfAborted();
    if (this.closed || this.clearing) throw new Error("Index unavailable. Try again shortly.");
    const shared=this.active;
    const job=shared || this.begin(false,retry);
    const cancel=()=>job.controller.abort();
    if (!shared) signal.addEventListener("abort",cancel,{once:true});
    try {
      const result=await waitFor(job.promise,signal);
      signal.throwIfAborted();
      if (shared && (retry || this.timer)) return this.ensure(signal,retry);
      return result;
    } finally { signal.removeEventListener("abort",cancel); }
  }
  async clear() {
    this.clearing=true;
    window.clearTimeout(this.timer); this.timer=null;
    const pending=this.active;
    pending?.controller.abort();
    try {
      await pending?.promise.catch(()=>{});
      this.index.metadata=null;
      await this.index.store.clear();
      this.publish("Index cleared");
    } finally {
      this.clearing=false;
    }
  }
  async close() {
    this.closed=true;
    window.clearTimeout(this.timer); this.timer=null;
    const pending=this.active;
    pending?.controller.abort();
    await pending?.promise.catch(()=>{});
    await this.index.store.close();
  }
}
module.exports={BackgroundIndex};
