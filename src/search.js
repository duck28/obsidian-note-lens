"use strict";

// IndexedDB belongs to this desktop profile. Keep extracted text out of the cache.
// Each file is committed as a unit, so a cancelled build can resume later.
class IndexStore {
  constructor(vaultPath) {
    const id = require("crypto").createHash("sha256").update(vaultPath).digest("hex");
    this.name = "note-lens-" + id;
  }
  async open() {
    if (!this.connection) {
      this.connection = new Promise((resolve,reject)=>{
        const r = indexedDB.open(this.name,1);
        r.onupgradeneeded = () => r.result.createObjectStore("files",{keyPath:"path"});
        r.onsuccess = () => {
          r.result.onversionchange = () => this.close();
          resolve(r.result);
        };
        r.onerror = () => reject(r.error);
      });
    }
    return this.connection;
  }
  async close() {
    const db = this.connection;
    this.connection = null;
    if (db) (await db).close();
  }
  async run(mode, action) {
    const db = await this.open();
    return new Promise((resolve,reject)=>{
      const tx = db.transaction("files",mode);
      tx.onabort = () => reject(tx.error || new Error("Local index transaction failed."));
      const request = action(tx.objectStore("files"));
      tx.oncomplete = () => resolve(request?.result);
    });
  }
  read() { return this.run("readonly", store => store.getAll()); }
  write(records, remove=[]) {
    return this.run("readwrite", store=>{
      for (const path of remove) store.delete(path);
      for (const record of records) store.put(record);
    });
  }
  clear() { return this.run("readwrite",store=>store.clear()); }
}

function eligible(vault, exclusions, reader) {
  const blocked = exclusions.split(/\r?\n/).map(p=>p.trim().replace(/^\/+|\/+$/g,"").toLowerCase()).filter(Boolean);
  const files=reader ? vault.getFiles() : vault.getMarkdownFiles();
  return files.filter(file=>{
    if (reader && !reader.supports(file)) return false;
    const path = file.path.toLowerCase();
    return !blocked.some(p=>path===p || path.startsWith(p+"/"));
  });
}

function passages(text) {
  const ranges = [];
  let start = 0, line = 1;
  while (start < text.length) {
    let end = Math.min(text.length,start+1200);
    if (end < text.length) {
      const window = text.slice(start+700,end);
      for (const sep of ["\n\n","\n",". "," "]) {
        const boundary = start+700+window.lastIndexOf(sep);
        if (boundary >= start+700) { end=boundary+sep.length; break; }
      }
      if (/[\uDC00-\uDFFF]/.test(text[end])) end--;
    }
    if (text.slice(start,end).trim()) ranges.push({start,end,line});
    if (end === text.length) break;
    let next = end-150;
    if (/[\uDC00-\uDFFF]/.test(text[next])) next--;
    for (let i=start;i<next;i++) if (text[i]==="\n") line++;
    start = next;
  }
  return ranges;
}

function unit(values) {
  if (!Array.isArray(values) || !values.length || !values.every(Number.isFinite))
    throw new Error("Invalid local embedding.");
  const norm = Math.sqrt(values.reduce((sum,n)=>sum+n*n,0));
  if (!norm || !Number.isFinite(norm)) throw new Error("Invalid embedding length.");
  return Float32Array.from(values,n=>n/norm);
}

function dot(a,b) {
  if (a.length!==b.length) throw new Error("Embedding size changed. Clear the index in settings and retry.");
  let sum = 0;
  for (let i=0;i<a.length;i++) sum += a[i]*b[i];
  return sum;
}

const stamp = file => [file.stat.mtime,file.stat.size,file.stat.ctime].join("/");
const pause = () => new Promise(resolve=>window.setTimeout(resolve,0));
class VaultIndex {
  constructor(vault,store,reader) {
    this.reader=reader;
    this.vault = vault;
    this.store = store;
    this.revisions = new Map();
    this.counter = 0;
  }
  modified(path) {
    this.revisions.set(path,++this.counter);
  }
  async read(file,signal,page,progress) {
    return this.reader ? this.reader.read(file,signal,page,progress) : {sections:[{text:await this.vault.cachedRead(file)}]};
  }
  async update(model,exclusions,signal,progress,retry=false,light=false) {
    const files = eligible(this.vault,exclusions,this.reader);
    const paths = new Map(files.map(f=>[f.path,(this.reader?.version(f)||"1")+"/"+model.id]));
    for (const path of this.revisions.keys()) if (!paths.has(path)) this.revisions.delete(path);
    // Repeated background updates retain only stamps and counts between scans.
    // Load vectors on demand for foreground searches.
    const summarize = r=>({path:r.path,stamp:r.stamp,version:r.version,
      issue:r.issue,rangeCount:r.rangeCount ?? r.ranges.length});
    const old = light && this.metadata ? this.metadata.values() : await this.store.read();
    this.metadata=null;
    signal.throwIfAborted();
    const current = new Map();
    const remove = [];
    for (const record of old) {
      if (!paths.has(record.path) || record.version !== paths.get(record.path)) remove.push(record.path);
      else current.set(record.path,light?summarize(record):record);
    }
    if (remove.length) await this.store.write([],remove);
    const queue = files.filter(f=>(retry && current.get(f.path)?.issue) || this.revisions.has(f.path) || current.get(f.path)?.stamp!==stamp(f));
    const total = files.length;
    let complete = total-queue.length;
    progress(complete,total);
    // Group small notes together. A single large file can span many API batches.
    while (queue.length) {
      signal.throwIfAborted();
      const group = [], inputs = [];
      while (queue.length && group.length<12 && inputs.length<12) {
        const file = queue.pop();
        const record = {path:file.path,stamp:stamp(file),version:paths.get(file.path),ranges:[]};
        if (!paths.has(file.path)) throw new Error("A file moved during indexing. Retry to refresh the file list.");
        const revision = this.revisions.get(file.path);
        const {sections,issue}=await this.read(file,signal,undefined,(page,pages)=>{
          progress(complete+group.length,total,page,pages,"page");
        });
        signal.throwIfAborted();
        if (issue) record.issue=issue;
        group.push({file,record,revision});
        for (const {text,page,slide,sheet,ocr} of sections) {
          for (const range of passages(text)) {
            if (page) range.page=page;
            if (slide) range.slide=slide;
            if (sheet) range.sheet=sheet;
            if (ocr) range.ocr=true;
            record.ranges.push(range);
            inputs.push({range,text:record.path.slice(-200)+"\n"+text.slice(range.start,range.end)});
          }
        }
      }
      for (let offset=0;offset<inputs.length;offset+=12) {
        signal.throwIfAborted();
        if (group.some(({file,record})=>file.path!==record.path))
          throw new Error("A file moved during indexing. Run the search again.");
        const batch = inputs.slice(offset,offset+12);
        const vectors = await model.encode(batch.map(item=>item.text));
        signal.throwIfAborted();
        batch.forEach(({range},i)=>range.vector=unit(vectors[i]));
        if (inputs.length>12) progress(complete,total,Math.min(offset+12,inputs.length),inputs.length);
      }
      const ready = [];
      for (const {file,record,revision} of group) {
        if (file.path!==record.path || stamp(file)!==record.stamp || this.revisions.get(record.path)!==revision)
          throw new Error("A file changed while indexing. Run the search again to refresh it.");
        ready.push(record);
        current.set(record.path,light?summarize(record):record);
      }
      signal.throwIfAborted();
      await this.store.write(ready);
      for (const {record,revision} of group) {
        if (this.revisions.get(record.path)===revision) this.revisions.delete(record.path);
      }
      complete+=ready.length;
      progress(complete,total);
      await pause();
    }
    signal.throwIfAborted();
    this.metadata=light?current:new Map([...current].map(([path,r])=>[path,summarize(r)]));
    return [...current.values()];
  }

  async search(records,model,question,limit,signal,previous="") {
    if (!records.length) throw new Error("No supported files to search. Check your exclusions.");
    // Include a little context for short follow-ups, never past generated answers.
    const context = previous && question.length<100 ? "\nPrevious question: "+previous.slice(0,300) : "";
    const vectors = await model.encode(context ? [question,question+context] : [question],true);
    const q = unit(vectors[0]), follow = context ? unit(vectors[1]) : null;
    const ranked = [];
    let work = 0;
    for (const record of records) {
      for (const range of record.ranges) {
        if (++work%1500===0) { await pause(); signal.throwIfAborted(); }
        const similarity = dot(q,range.vector);
        const score = follow ? 0.55*similarity + 0.45*dot(follow,range.vector) : similarity;
        ranked.push({record,range,score});
      }
    }
    ranked.sort((a,b)=>b.score-a.score);
    const hits = [], texts = new Map(), counts = new Map();
    // Prefer coverage of several notes without losing relevant adjacent passages.
    for (const cap of [2,8]) {
      for (const hit of ranked) {
        signal.throwIfAborted();
        if (hits.length===8 || limit<=0) break;
        const {record,range} = hit;
        const {path} = record;
        if ((hits.length && range.end-range.start>limit) || hit.used || (counts.get(path)||0)>=cap) continue;
        const file = this.vault.getAbstractFileByPath(path);
        if (!file || this.revisions.has(path) || stamp(file)!==record.stamp) continue;
        const key = path+"\0"+(range.page||0);
        if (!texts.has(key)) {
          const {sections}=await this.read(file,signal,range.page);
          texts.set(key,sections);
        }
        const body = texts.get(key).find(s=>s.page===range.page && s.slide===range.slide && s.sheet===range.sheet)?.text;
        if (!body) continue;
        if (this.revisions.has(path) || file.path!==path || stamp(file)!==record.stamp) continue;
        const text = body.slice(range.start,range.end);
        if (!text.trim()) continue;
        const excerpt = text.slice(0,limit);
        const {line,page,slide,sheet,ocr}=range;
        hits.push({path,text:excerpt,line,page,slide,sheet,ocr,selection:true,score:hit.score});
        hit.used = true;
        counts.set(path,(counts.get(path)||0)+1);
        limit-=excerpt.length;
      }
    }
    signal.throwIfAborted();
    if (!hits.length) throw new Error("No available passages. Check your files and refresh the index.");
    return hits.sort((a,b)=>b.score-a.score);
  }
}

module.exports = { IndexStore, VaultIndex, eligible, passages, unit, dot };
