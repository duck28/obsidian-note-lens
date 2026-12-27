"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const {models, messages, chat, portNumber, decoder} = require("../src/local");

const sources = [{path:"Example.md",text:"Juniper",selection:true}];

test("port is numeric and cannot encode another destination",()=>{
  for (const value of [0,65536,-1,"1234/api","example.com"," 8080","1e3","08:80",null])
    assert.throws(()=>portNumber(value));
  assert.equal(portNumber("11434"),11434);
});

test("only the supplied snapshots and last two complete turns are included",()=>{
  const history=[1,2,3].map(i=>({prompt:"q"+i,answer:"a"+i}));
  const result=messages(sources,history,"Now?",7);
  assert.deepEqual(result.slice(1).map(m=>m.content),["q2","a2","q3","a3","Now?"]);
  assert.match(result[0].content,/Juniper/);
  assert.throws(()=>messages(sources,history,"Now?",6),/exceed/);
  assert.throws(()=>messages([],history,"Now?",6),/Add a note/);
  assert.throws(()=>messages(sources,history," ",7),/question/);
});

test("SSE ignores reasoning and detects incomplete output",()=>{
  const pieces=[];
  const d=decoder(false,s=>pieces.push(s));
  d.line(': keepalive');
  d.line('data: {"choices":[{"delta":{"reasoning_content":"internal"}}]}');
  d.line('data: {"choices":[{"delta":{"content":"Monday"}}]}');
  assert.throws(d.finish,/ended early/);
  d.line('data: {"choices":[{"delta":{},"finish_reason":"length"}]}');
  d.line('data: [DONE]');
  assert.equal(d.finish().limit,true);
  assert.deepEqual(pieces,["Monday"]);
});

test("malformed and failed Ollama streams fail visibly",()=>{
  const d=decoder(true,()=>{});
  assert.throws(()=>d.line("not JSON"),/Invalid streaming/);
  assert.throws(()=>d.line('{"error":"context exhausted"}'),/context exhausted/);
  d.line('{"done":true}');
  assert.throws(d.finish,/No answer/);
});

async function mock(t,provider,handler) {
  const calls=[];
  const app=http.createServer(async(req,res)=>{
    let text="";
    for await (const chunk of req) text+=chunk;
    calls.push({url:req.url,body:text?JSON.parse(text):null});
    handler(req.url,res);
  });
  await new Promise((resolve,reject)=>app.on("error",reject).listen(0,"127.0.0.1",resolve));
  t.after(()=>{ app.closeAllConnections();app.close(); });
  return {server:{provider,port:app.address().port}, calls};
}

test("remote aliases and embedding models receive no note data",async t=>{
  const {server,calls}=await mock(t,"ollama",(path,res)=>{
    if (path==="/api/tags") res.end(JSON.stringify({models:[
      {name:"test-cloud"},{name:"test:cloud"},{name:"remote",remote_model:"large"},
      {name:"embedding",capabilities:["embedding"]},{name:"innocent"}
    ]}));
    else res.end(JSON.stringify({remote_host:"remote.example"}));
  });
  assert.deepEqual(await models(server),["innocent"]);
  await assert.rejects(chat(server,"innocent",messages(sources,[],"When?",100),undefined,()=>{}),/locally/);
  assert.equal(calls.at(-1).url,"/api/show");
  assert.doesNotMatch(JSON.stringify(calls),/Juniper|When/);
});

test("Ollama preserves split UTF-8 bytes and an unterminated final line",async t=>{
  const {server,calls}=await mock(t,"ollama",(path,res)=>{
    if (path==="/api/tags") return res.end('{"models":[{"name":"local"}]}');
    if (path==="/api/show") return res.end('{"capabilities":["completion"]}');
    const bytes=Buffer.from('{"message":{"content":"Zürich"}}\n{"done":true}');
    const i=bytes.indexOf("ü")+1;
    res.write(bytes.subarray(0,i));
    setTimeout(()=>res.end(bytes.subarray(i)),10);
  });
  let answer="";
  await chat(server,"local",messages(sources,[],"Where?",10),undefined,s=>answer+=s);
  assert.equal(answer,"Zürich");
  assert.equal(calls[2].url,"/api/chat");
  assert.equal(calls[2].body.stream,true);
});

test("llama.cpp model lookup and chat use v1 routes",async t=>{
  const {server,calls}=await mock(t,"llama",(path,res)=>{
    if (path==="/v1/models") return res.end('{"data":[{"id":"test"}]}');
    res.end('data: {"choices":[{"delta":{"content":"A"}}]}\r\n\r\ndata: [DONE]\n');
  });
  let result="";
  await chat(server,"test",messages(sources,[],"What?",10),undefined,s=>result+=s);
  assert.equal(result,"A");
  assert.equal(calls[1].url,"/v1/chat/completions");
});

test("redirects are never followed",async t=>{
  const {server,calls}=await mock(t,"llama",(_,res)=>res.writeHead(307,{Location:"/other"}).end());
  await assert.rejects(models(server),/307/);
  assert.equal(calls.length,1);
});

test("requests are cancellable while waiting for a server",async t=>{
  const controller=new AbortController();
  const {server}=await mock(t,"ollama",()=>controller.abort());
  await assert.rejects(models(server,controller.signal),{name:"AbortError"});
});

test("embedding aliases marked as remote are rejected before indexing",async t=>{
  const {embedder}=require("../src/local");
  const {server,calls}=await mock(t,"ollama",(path,res)=>{
    if (path==="/api/tags") return res.end('{"models":[{"name":"bge-m3:latest","digest":"v1"}]}');
    res.end('{"remote_model":"external","capabilities":["embedding"]}');
  });
  await assert.rejects(embedder(server.port,"bge-m3:latest"),/verified local/);
  assert.deepEqual(calls.map(c=>c.url),["/api/tags","/api/show"]);
});
