"use strict";
global.window = require("node:timers");
const test=require("node:test");
const assert=require("node:assert/strict");
const {BackgroundIndex}=require("../src/background");
const sleep=ms=>new Promise(done=>setTimeout(done,ms));
async function until(check){
  for(let i=0;i<200;i++){if(check()) return;await sleep(3);}
  throw Error("Condition timed out");
}
function setup(t,update,background=true) {
  const calls=[],states=[],dirty=[];
  const settings={background,exclusions:"Private"};
  const index={
    reader:{supports:f=>f.extension==="md"},
    modified:path=>dirty.push(path),
    store:{clear:async()=>states.push("cleared"),close:async()=>states.push("closed")},
    update:async(model,exclusions,signal,progress,retry,light)=>{
      calls.push({exclusions,retry,light});
      if(update) await update(signal,calls.length);
      return [{path:"A.md",rangeCount:2}];
    }
  };
  const jobs=new BackgroundIndex(index,settings,async()=>({id:"test"}),s=>states.push(s.label),10,25);
  t.after(()=>jobs.close());
  jobs.start();
  return {jobs,calls,states,dirty,settings};
}
test("background startup coalesces pending edits and tracks renames",async t=>{
  const {jobs,calls,dirty}=setup(t);
  for(let i=0;i<5;i++) jobs.changed({path:"New.md",extension:"md"},"Old.md");
  await until(()=>jobs.state.files===1);
  assert.deepEqual(calls,[{exclusions:"Private",retry:false,light:true}]);
  assert.ok(dirty.includes("Old.md"));
  jobs.changed({path:"clip.mp4",extension:"mp4"});
  await sleep(25);
  assert.equal(calls.length,1);
});
test("a query can detach without interrupting a background scan",async t=>{
  let finish;
  const {jobs,calls}=setup(t,()=>new Promise(resolve=>{finish=resolve;}));
  await until(()=>finish);
  const ctrl=new AbortController();
  const result=jobs.ensure(ctrl.signal);
  ctrl.abort();
  await assert.rejects(result,{name:"AbortError"});
  assert.equal(jobs.active.controller.signal.aborted,false);
  finish();
  await until(()=>!jobs.active);
  assert.equal(calls.length,1);
});
test("changes during an update queue one more pass",async t=>{
  const {jobs,calls}=setup(t,()=>sleep(18));
  await until(()=>calls.length===1);
  jobs.changed({path:"draft.md",extension:"md"});
  jobs.changed({path:"draft.md",extension:"md"});
  await until(()=>calls.length===2&&!jobs.active);
  assert.equal(calls.length,2);
});
test("offline updates retry and recover",async t=>{
  const {jobs,calls}=setup(t,async(_,n)=>{if(n===1) throw Error("offline");});
  await until(()=>jobs.state.error==="offline");
  await until(()=>jobs.state.files===1);
  assert.equal(calls.length,2);
});
test("manual search remains available with automatic indexing off",async t=>{
  const {jobs,calls}=setup(t,null,false);
  jobs.changed({path:"note.md",extension:"md"});
  await sleep(25);
  assert.equal(calls.length,0);
  await jobs.ensure(new AbortController().signal,true);
  assert.equal(calls[0].light,false);
  assert.equal(calls[0].retry,true);
});
test("clearing stops a pending scan and removes the index only after it ends",async t=>{
  const {jobs,states,calls,settings}=setup(t,async signal=>{await sleep(15);signal.throwIfAborted();});
  await until(()=>calls.length===1);
  settings.background=false;
  await jobs.clear();
  assert.equal(states.at(-2),"cleared");
  assert.equal(jobs.state.label,"Index cleared");
  await sleep(25);
  assert.equal(calls.length,1);
});
