"use strict";
global.window = require("node:timers");
const test=require("node:test");
const assert=require("node:assert/strict");
const {AttachmentReader,locationText,pdfText,zipParts}=require("../src/attachments");
const {VaultIndex,eligible}=require("../src/search");
const signal=new AbortController().signal;
const noop=()=>{};
const file=path=>({path,extension:path.split(".").pop(),stat:{mtime:1,ctime:1,size:100}});
const bytes=text=>new TextEncoder().encode(text).buffer;

test("attachments respect exact exclusions, OCR opt-in and the master switch",()=>{
  const vault={getFiles:()=>["A.md","B.PDF","C.png","D.mp4","Private/X.docx","Private2/Y.xlsx","Form.csv","test.pptx"].map(file)};
  const settings={attachments:true};
  const reader=new AttachmentReader(vault,settings);
  const paths=()=>eligible(vault,"private/\nForm.csv",reader).map(f=>f.path);
  assert.deepEqual(paths(),["A.md","B.PDF","Private2/Y.xlsx","test.pptx"]);
  const v=reader.version(file("B.pdf"));
  settings.ocr=true;
  assert.equal(paths().includes("C.png"),process.platform==="darwin");
  assert.equal(reader.version(file("B.pdf"))!==v,process.platform==="darwin");
  settings.attachments=false;
  assert.deepEqual(paths(),["A.md"]);
});

test("Canvas only includes text cards, and text attachments must be UTF-8",async()=>{
  const data={
    "Cards.canvas":bytes(JSON.stringify({nodes:[{type:"text",text:"Hello"},{type:"link",url:"https://example.com"},{type:"file",file:"Private.md"}]})),
    "note.txt":Uint8Array.of(255,253).buffer,
    "data.tsv":bytes("Item\tQuantity\nMug\t12")
  };
  const reader=new AttachmentReader({readBinary:f=>data[f.path]},{attachments:true});
  const read=name=>reader.read(file(name),signal);
  assert.equal((await read("Cards.canvas")).sections[0].text,"Hello");
  assert.ok((await read("note.txt")).issue);
  assert.match((await read("data.tsv")).sections[0].text,/Mug\t12/);
});

test("invalid archives, oversized files and cancellation are handled independently",async()=>{
  const reader=new AttachmentReader({readBinary:()=>bytes("bad")},{attachments:true});
  assert.throws(()=>zipParts(bytes("broken")));
  assert.match((await reader.read(file("X.docx"),signal)).issue,/invalid/i);
  const big=file("Big.pdf");
  big.stat.size=65*1024*1024;
  assert.match((await reader.read(big,signal)).issue,/64 MiB/);
  await assert.rejects(reader.read(big,AbortSignal.abort()),{name:"AbortError"});
});

test("PDF words respect line breaks and citations retain their format",()=>{
  assert.equal(pdfText([{str:"Blue"},{str:"Heron",hasEOL:true},{type:"start"},{str:"Cabin"}]),"Blue Heron\nCabin");
  assert.equal(locationText({page:8,ocr:true}),"page 8 · OCR");
  assert.equal(locationText({sheet:3,line:6}),"sheet 3");
  assert.equal(locationText({slide:2}),"slide 2");
  assert.equal(locationText({path:"X.docx",line:8}),"paragraph 8");
});

test("page offsets stay separate, warnings survive reopening and no document text is cached",async()=>{
  const files=[file("Book.pdf"),file("Locked.pdf")];
  const vault={getFiles:()=>files,getAbstractFileByPath:path=>files.find(f=>f.path===path)};
  const db=new Map();
  const store={read:async()=>[...db.values()],write:async(rows,remove=[])=>{
    for (const key of remove) db.delete(key);
    for (const row of rows) db.set(row.path,structuredClone(row));
  }};
  const reads=[];
  const reader={supports:()=>true,version:()=>"1",read:async(f,s,page)=>{
    reads.push([f.path,page]);
    if(f.path==="Locked.pdf") return {sections:[],issue:"Password required"};
    return {sections:[{page:1,text:"First paragraph"},{page:2,text:"Special content",ocr:true}].filter(r=>!page||page===r.page)};
  }};
  const model={id:"tiny",encode:async input=>input.map(s=>s.includes("Special")?[1,0]:[0,1])};
  const idx=new VaultIndex(vault,store,reader);
  const records=await idx.update(model,"",signal,noop);
  assert.doesNotMatch(JSON.stringify(records),/Special|paragraph/);
  assert.equal(db.get("Locked.pdf").issue,"Password required");
  const hits=await idx.search(records,model,"Special",500,signal);
  assert.equal(hits[0].text,"Special content");
  assert.equal(hits[0].page,2);
  assert.equal(hits[0].ocr,true);
  assert.deepEqual(reads.at(-2),["Book.pdf",2]);
  reads.length=0;
  await idx.update(model,"",signal,noop);
  assert.equal(reads.length,0);
  await idx.update(model,"",signal,noop,true);
  assert.deepEqual(reads,[["Locked.pdf",undefined]]);
  await idx.update(model,"Book.pdf",signal,noop);
  assert.equal(db.has("Book.pdf"),false);
});
