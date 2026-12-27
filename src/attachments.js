"use strict";

const plain = new Set(["txt","csv","tsv","canvas"]);
const office = new Set(["docx","pptx","xlsx"]);
const images = new Set(["png","jpg","jpeg","heic","webp"]);
const ext = file => (file.extension || file.path.split(".").pop()).toLowerCase();
const MB = 1024 * 1024;
const charLimit = 4000000;

class Skip extends Error {}
function check(ok, reason="Unsupported or damaged document") {
  if (!ok) throw new Skip(reason);
}

// Read only the XML members requested by the format reader. No writes to disk,
// relationship downloads, macro execution, or conversion of embedded files.
function zipParts(bytes) {
  const buf = Buffer.from(bytes);
  let end = buf.length-22;
  for (;end>=Math.max(0,buf.length-65557);end--) {
    if (buf.readUInt32LE(end)===0x06054b50 && end+22+buf.readUInt16LE(end+20)===buf.length) break;
  }
  check(end>=Math.max(0,buf.length-65557),"Locked or invalid Office document");
  const count=buf.readUInt16LE(end+10);
  let at=buf.readUInt32LE(end+16), remaining=32*MB;
  check(count<=10000 && at<=end,"Office package is too large");
  const parts=new Map();
  for (let i=0;i<count;i++) {
    check(at+46<=end && buf.readUInt32LE(at)===0x02014b50);
    const size=buf.readUInt16LE(at+28);
    const name=buf.toString("utf8",at+46,at+46+size);
    if (/^(?:word|xl|ppt)\/[\w./-]+\.(xml|rels)$/.test(name)) parts.set(name,at);
    at+=46+size+buf.readUInt16LE(at+30)+buf.readUInt16LE(at+32);
    check(at<=end);
  }
  return {parts, read(name) {
    const off=parts.get(name);
    check(off!==undefined);
    const method=buf.readUInt16LE(off+10), compressed=buf.readUInt32LE(off+20);
    const size=buf.readUInt32LE(off+24), local=buf.readUInt32LE(off+42);
    check(!(buf.readUInt16LE(off+8)&1) && [0,8].includes(method),"Locked or unsupported Office file");
    check(size<=remaining && size<=16*MB,"Office XML exceeds the extraction limit");
    remaining-=size;
    check(local+30<=end && buf.readUInt32LE(local)===0x04034b50);
    const start=local+30+buf.readUInt16LE(local+26)+buf.readUInt16LE(local+28);
    check(start+compressed<=end);
    const data=buf.subarray(start,start+compressed);
    const xml=method===0 ? data : require("zlib").inflateRawSync(data,{maxOutputLength:Math.max(1,size)});
    check(xml.length===size);
    const text=xml.toString("utf8");
    check(!/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(text),"Unsupported XML declaration");
    const doc=new DOMParser().parseFromString(text,"application/xml");
    check(!doc.getElementsByTagName("parsererror").length);
    return doc;
  }};
}
const all = (node,name)=>Array.from(node.getElementsByTagNameNS("*",name));
const content = (node,name)=>all(node,name).map(n=>n.textContent).join("");
const paragraphs = doc => all(doc,"p").map(p=>content(p,"t")).filter(Boolean).join("\n");

function officeSections(bytes,type) {
  const zip=zipParts(bytes);
  if (type==="docx") return [{text:paragraphs(zip.read("word/document.xml"))}];
  const isSlides=type==="pptx";
  const base=isSlides?"ppt":"xl", name=isSlides?"presentation.xml":"workbook.xml";
  const doc=zip.read(base+"/"+name);
  const rels=zip.read(base+"/_rels/"+name+".rels");
  const links=new Map();
  for (const rel of all(rels,"Relationship")) {
    if (rel.getAttribute("TargetMode")==="External") continue;
    const to=rel.getAttribute("Target")||"";
    links.set(rel.getAttribute("Id"),to.startsWith("/")?to.slice(1):base+"/"+to);
  }
  const parts=all(doc,isSlides?"sldId":"sheet");
  check(parts.length<=1000,"Too many sheets or slides");
  const strings= !isSlides && zip.parts.has("xl/sharedStrings.xml")
    ? all(zip.read("xl/sharedStrings.xml"),"si").map(si=>content(si,"t")) : [];
  let chars=0;
  return parts.map((part,index)=>{
    const id=part.getAttribute("r:id") || Array.from(part.attributes).find(a=>a.prefix && a.localName==="id")?.value;
    const target=links.get(id);
    if (isSlides) {
      check(/^ppt\/slides\/slide\d+\.xml$/.test(target));
      return {slide:index+1,text:paragraphs(zip.read(target))};
    }
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(target) || ["hidden","veryHidden"].includes(part.getAttribute("state"))) return {text:""};
    const rows=[];
    for (const row of all(zip.read(target),"row")) {
      if (["1","true"].includes(row.getAttribute("hidden"))) continue;
      const cells=[];
      for (const cell of all(row,"c")) {
        const kind=cell.getAttribute("t"), raw=content(cell,"v");
        const value=kind==="s" ? strings[Number(raw)] : kind==="inlineStr"?content(cell,"t"):raw;
        if (value) {
          chars+=value.length+10;
          check(chars<=charLimit,"Workbook exceeds the text limit");
          cells.push((cell.getAttribute("r")||"")+" "+value);
        }
      }
      if (cells.length) rows.push(cells.join(" | "));
    }
    // Sheet titles are embedded in memory only, not stored in index metadata.
    return {sheet:index+1,text:rows.length ? (part.getAttribute("name")||"")+"\n"+rows.join("\n") : ""};
  });
}

// The script is fixed. Only image bytes go through stdin, never a user path,
// shell command or note text. Vision runs on the Mac without a model service.
const visionScript = `
ObjC.import("Foundation");
ObjC.import("Vision");
function run() {
  const bytes = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const request = $.VNRecognizeTextRequest.alloc.init;
  request.recognitionLevel = 0;
  request.usesLanguageCorrection = true;
  if (request.respondsToSelector("setAutomaticallyDetectsLanguage:")) request.automaticallyDetectsLanguage = true;
  const reader = $.VNImageRequestHandler.alloc.initWithDataOptions(bytes,$({}));
  const error = Ref();
  if (!reader.performRequestsError($([request]),error)) throw Error("Vision recognition failed");
  const items = request.results;
  const lines = [];
  for (let i=0; i<items.count; i++) {
    const candidates=items.objectAtIndex(i).topCandidates(1);
    if (candidates.count) lines.push(ObjC.unwrap(candidates.objectAtIndex(0).string));
  }
  return JSON.stringify(lines);
}
`;
function recognize(bytes,signal) {
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const child=require("child_process").execFile("/usr/bin/osascript",
      ["-l","JavaScript","-e",visionScript],
      {signal,timeout:90000,maxBuffer:2*MB},(err,stdout)=>{
        if (err) return reject(new Skip("macOS OCR could not read the image"));
        try { resolve(JSON.parse(stdout).join("\n")); }
        catch { reject(new Skip("Invalid OCR response")); }
      });
    child.stdin.on("error",()=>{}); // execFile reports failures and cancellation.
    child.stdin.end(Buffer.from(bytes));
  });
}

async function scanPage(page,signal) {
  const base=page.getViewport({scale:1});
  const viewport=page.getViewport({scale:Math.min(3,2400/Math.max(base.width,base.height))});
  const canvas=activeDocument.createElement("canvas");
  canvas.width=Math.ceil(viewport.width);
  canvas.height=Math.ceil(viewport.height);
  try {
    const task=page.render({canvasContext:canvas.getContext("2d"),viewport});
    const cancel=()=>task.cancel();
    signal.addEventListener("abort",cancel,{once:true});
    try { await task.promise; } finally { signal.removeEventListener("abort",cancel); }
    const image=await new Promise(resolve=>canvas.toBlob(resolve,"image/png"));
    return await recognize(await image.arrayBuffer(),signal);
  } finally { canvas.width=canvas.height=0; }
}

function pdfText(items) {
  let text="";
  for (const item of items) {
    if (typeof item.str!=="string") continue;
    if (item.str && text && !/\s$/.test(text) && !/^\s/.test(item.str)) text+=" ";
    text+=item.str+(item.hasEOL?"\n":"");
  }
  return text.trim();
}

async function pdfSections(bytes,ocr,signal,onlyPage,progress) {
  const pdfjs=await require("obsidian").loadPdfJs();
  signal.throwIfAborted();
  const loader=pdfjs.getDocument({data:new Uint8Array(bytes),isEvalSupported:false,
    useWorkerFetch:false,disableFontFace:true,maxImageSize:32000000});
  const stop=()=>{loader.destroy().catch(()=>{});};
  signal.addEventListener("abort",stop,{once:true});
  try {
    const doc=await loader.promise;
    const sections=[];
    let empty=0,failed=0,total=0;
    check(doc.numPages<=1500,"PDF exceeds 1,500 pages");
    for (let n=onlyPage||1;n<=(onlyPage||doc.numPages);n++) {
      signal.throwIfAborted();
      progress?.(n,doc.numPages);
      let page;
      try {
        page=await doc.getPage(n);
        let text=pdfText((await page.getTextContent()).items);
        const scanned=!text && ocr;
        if (scanned) text=await scanPage(page,signal);
        if (text.trim()) sections.push({page:n,text,ocr:scanned});
        else empty++;
        total+=text.length;
      } catch { signal.throwIfAborted(); failed++; }
      finally { page?.cleanup(); }
      check(total<=charLimit,"PDF exceeds the text limit");
    }
    const warnings=[];
    if (empty) warnings.push(empty+" page(s) without text"+(ocr?"":" · try macOS OCR for scans"));
    if (failed) warnings.push(failed+" unreadable page(s)");
    return {sections,issue:warnings.join(" · ")};
  } catch (err) {
    signal.throwIfAborted();
    if (err.name==="PasswordException") throw new Skip("Password-protected PDF");
    if (err instanceof Skip) throw err;
    throw new Skip("Unable to read PDF");
  } finally {
    signal.removeEventListener("abort",stop);
    await loader.destroy().catch(()=>{});
  }
}

class AttachmentReader {
  constructor(vault,settings) {
    this.vault=vault;
    this.settings=settings;
  }
  get ocr() { return process.platform==="darwin" && !!this.settings.ocr; }
  supports(file) {
    const type=ext(file);
    return type==="md" || (this.settings.attachments &&
      (type==="pdf" || office.has(type) || plain.has(type) || (this.ocr && images.has(type))));
  }
  version(file) {
    const type=ext(file);
    return type==="md" ? "1" : "a1"+(this.ocr && (type==="pdf" || images.has(type)) ? "-ocr" : "");
  }
  async read(file,signal,onlyPage,progress) {
    const type=ext(file);
    try {
      signal.throwIfAborted();
      check(this.supports(file),"File type disabled");
      if (type==="md") return {sections:[{text:await this.vault.cachedRead(file)}]};
      check(file.stat.size<=64*MB,"Attachment exceeds 64 MiB");
      const bytes=await this.vault.readBinary(file);
      signal.throwIfAborted();
      if (type==="pdf") return await pdfSections(bytes,this.ocr,signal,onlyPage,progress);
      let sections;
      if (plain.has(type)) {
        check(bytes.byteLength<=16*MB,"Text file is too large");
        let text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
        check(!text.includes("\0"),"Expected UTF-8 text");
        if (type==="canvas") {
          text=JSON.parse(text).nodes.filter(n=>n.type==="text" && typeof n.text==="string").map(n=>n.text).join("\n\n");
        }
        sections=[{text}];
      } else if (office.has(type)) sections=officeSections(bytes,type);
      else sections=[{text:await recognize(bytes,signal),ocr:true}];
      check(sections.reduce((sum,s)=>sum+s.text.length,0)<=charLimit,"Attachment exceeds the text limit");
      check(sections.some(s=>s.text.trim()),"No readable text");
      return {sections};
    } catch (err) {
      signal.throwIfAborted();
      return {sections:[], issue:err instanceof Skip ? err.message : "Unable to extract text"};
    }
  }
}
function locationText(source) {
  const prefix=source.page?"page "+source.page:source.slide?"slide "+source.slide:
    source.sheet?"sheet "+source.sheet:source.ocr?"image":source.line && /\.docx$/i.test(source.path)?"paragraph "+source.line:source.line?"line "+source.line:"";
  return prefix+(source.ocr?" · OCR":"");
}
module.exports={AttachmentReader,locationText,zipParts,pdfText};
