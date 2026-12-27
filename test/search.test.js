"use strict";
global.window = require("node:timers");
const test = require("node:test");
const assert = require("node:assert/strict");
const {VaultIndex,passages,dot,unit} = require("../src/search");
const signal = new AbortController().signal;
const ignore = ()=>{};

function fixture(notes) {
  const files = Object.entries(notes).map(([path,text])=>({path,text,stat:{mtime:1,ctime:1,size:text.length}}));
  const db = new Map();
  const store = {
    async read(){return structuredClone([...db.values()]);},
    async write(rows,remove){
      for(const path of remove||[]) db.delete(path);
      for(const row of rows) db.set(row.path,structuredClone(row));
    }
  };
  const vault = {
    getMarkdownFiles:()=>files,
    getAbstractFileByPath:p=>files.find(f=>f.path===p),
    cachedRead:async f=>f.text
  };
  const embedded=[];
  const model = {
    id:"sample-v1",
    async encode(input,query) {
      if (!query) embedded.push(...input);
      return input.map(s=>/car|automobile/i.test(s)?[1,0]:[0,1]);
    }
  };
  const index=new VaultIndex(vault,store);
  const run=(exclude="")=>index.update(model,exclude,signal,ignore);
  return {db,files,vault,store,index,model,embedded,run};
}

test("passages cover a long note, retain line numbers and avoid splitting emoji",()=>{
  const text=("😀".repeat(605)+"\n").repeat(6)+"end";
  let end=0;
  for(const r of passages(text)){
    assert.ok(r.start<=end && r.end>end && r.end-r.start<=1200);
    assert.ok(text.slice(r.start,r.end).isWellFormed());
    assert.equal(r.line,text.slice(0,r.start).split("\n").length);
    end=r.end;
  }
  assert.equal(end,text.length);
  assert.deepEqual(passages(" \n\n"),[]);
});

test("same model and file stamps reuse saved vectors after reopen",async()=>{
  const f=fixture({"A.md":"blue automobile","B.md":"bicycle"});
  await f.run();
  const fresh = new VaultIndex(f.vault,f.store);
  const rows=await fresh.update(f.model,"",signal,ignore);
  assert.equal(f.embedded.length,2);
  assert.doesNotMatch(JSON.stringify(rows),/blue automobile|bicycle/);
  const result=await fresh.search(rows,f.model,"car",500,signal);
  assert.equal(result[0].path,"A.md");
  assert.equal(result[0].text,"blue automobile");
  f.model.id="sample-v2";
  await f.run();
  assert.equal(f.embedded.length,4);
});

test("edits, renames, removals and additions only encode affected files",async()=>{
  const f=fixture({"A.md":"a","B.md":"b","C.md":"c","D.md":"d"});
  await f.run();
  const [a,b,c]=f.files;
  a.text="x"; f.index.modified(a.path);
  b.path="new.md";
  f.files.splice(f.files.indexOf(c),1);
  f.files.push({...c,path:"Added.md"});
  await f.run();
  assert.equal(f.embedded.length,7);
  assert.deepEqual([...f.db.keys()].sort(),["A.md","Added.md","D.md","new.md"]);
});

test("excluded note and folder are removed and never embedded on refresh",async()=>{
  const f=fixture({"Private/One.md":"secret","private2/Two.md":"safe","Diary.md":"diary"});
  await f.run();
  f.embedded.length=0;
  for(const file of f.files) file.stat.mtime++;
  await f.run("/private/\nDiary.md");
  assert.deepEqual([...f.db.keys()],["private2/Two.md"]);
  assert.deepEqual(f.embedded,["private2/Two.md\nsafe"]);
});

test("interrupted builds resume after the last committed batch",async()=>{
  const f=fixture(Object.fromEntries(Array.from({length:16},(_,i)=>[i+".md","text"])));
  const ctrl=new AbortController();
  await assert.rejects(f.index.update(f.model,"",ctrl.signal,n=>{if(n>=12) ctrl.abort();}),{name:"AbortError"});
  assert.equal(f.db.size,12);
  await f.run();
  assert.equal(f.embedded.length,16);
  assert.equal(f.db.size,16);
});

test("failed rebuild does not lose a pending same-size edit",async()=>{
  const f=fixture({"A.md":"old"});
  await f.run();
  f.files[0].text="new"; f.index.modified("A.md");
  const previous=f.model.encode;
  f.model.encode=()=>{throw Error("offline");};
  await assert.rejects(f.run(),/offline/);
  f.model.encode=previous;
  await f.run();
  assert.equal(f.embedded.at(-1),"A.md\nnew");
});

test("a move during embedding cannot commit the old path",async()=>{
  const f=fixture({"Unsorted.md":"draft"});
  f.model.encode=async()=>{f.files[0].path="Private/X.md";return [[1,0]];};
  await assert.rejects(f.run("Private"),/changed/);
  assert.equal(f.db.size,0);
});

test("ranking respects context budget and skips deleted content",async()=>{
  const f=fixture({"One.md":"car ".repeat(600),"Two.md":"automobile","Three.md":"other"});
  const rows=await f.run();
  f.files.splice(1,1);
  const hits=await f.index.search(rows,f.model,"car",500,signal);
  assert.equal(hits.length,1);
  assert.equal(hits[0].text.length,500);
  assert.equal(hits[0].path,"One.md");
});

test("invalid vectors and mixed dimensions fail visibly",()=>{
  assert.throws(()=>unit([0,0]));
  assert.throws(()=>unit([NaN]));
  assert.throws(()=>dot(unit([1]),unit([1,0])));
});
