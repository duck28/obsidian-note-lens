"use strict";
const {Plugin, Modal, ItemView, MarkdownView, FuzzySuggestModal, Notice, PluginSettingTab, Setting, setIcon} = require("obsidian");
const {BackgroundIndex} = require("./background");
const SIDEBAR = "note-lens-sidebar";
const {AttachmentReader,locationText} = require("./attachments");
const {IndexStore, VaultIndex, eligible} = require("./search");
const {embedder, PROVIDERS, portNumber, models, messages, chat} = require("./local");

const defaults = {provider:"ollama", ollama:11434, llama:8080, ollamaModel:"", llamaModel:"", limit:12000, embedding:"bge-m3:latest", exclusions:"", attachments:true, ocr:false, background:true};
const tasks = [
  ["align-left", "Summarize", "Summarize the main points in a short list. Preserve important names, dates and numbers."],
  ["list-checks", "Find tasks", "Extract action items as Markdown checkboxes. Include owners and due dates only if stated. Flag anything unassigned."],
  ["messages-square", "Find decisions", "Which decisions were made and which questions remain open? Separate them under two headings."],
  ["pen-line", "Rewrite", "Rewrite the source text for clarity in its original language, preserving all facts and the meaning. Return only the revised text without citations."]
];

function button(parent, icon, label, action, cls = "", iconOnly = false) {
  const el = parent.createEl("button", {cls, attr: {type:"button", "aria-label":label, title:label}});
  if (icon) setIcon(el.createSpan({cls:"nl-icon"}), icon);
  if (!iconOnly) el.createSpan({text:label});
  el.addEventListener("click", action);
  return el;
}

function option(select, value, label) {
  select.createEl("option", {value, text:label});
}
function snapshot(file, text, selection = false) {
  return {path:file.path, text, selection};
}

class NotePicker extends FuzzySuggestModal {
  constructor(app, owner) {
    super(app);
    this.owner = owner;
    this.setPlaceholder("Search note names and folders…");
  }
  getItems() {
    return this.app.vault.getMarkdownFiles().filter(f => !this.owner.sources.some(s => s.path === f.path));
  }
  getItemText(file) { return file.path; }
  async onChooseItem(file) {
    try {
      const text = await this.app.vault.cachedRead(file);
      if (!this.owner.closed && !this.owner.running) this.owner.add(snapshot(file, text));
    } catch { new Notice("Could not read this note. Try again."); }
  }
}

class LensPanel {
  constructor(plugin, host, initial, preset, vaultMode, sidebar=false) {
    this.app=plugin.app;
    this.host=host;
    this.sidebar=sidebar;
    this.contentEl=host.contentEl;
    this.plugin = plugin;
    this.settings = plugin.settings;
    this.sources = initial ? [initial] : [];
    this.turns = [];
    this.preset = preset;
    this.vaultMode = vaultMode;
  }
  onOpen() {
    const root = this.contentEl;
    this.plugin.panels.add(this);
    if (this.sidebar) {
      root.addClass("nl-sidebar");
      const title=root.createDiv({cls:"nl-sidebar-title"});
      title.createEl("strong",{text:"Note Lens"});
      const leaf=this.host.leaf;
      const pin=button(title,"pin","Pin",()=>leaf.setPinned(!leaf.getViewState().pinned),"nl-quiet");
      const updatePin=()=>{
        const pinned=!!leaf.getViewState().pinned;
        pin.empty();
        setIcon(pin.createSpan({cls:"nl-icon"}),pinned?"pin-off":"pin");
        pin.createSpan({text:pinned?"Unpin":"Pin"});
        pin.title=pinned?"Unpin Note Lens":"Pin Note Lens";
        pin.setAttribute("aria-label",pin.title);
        pin.setAttribute("aria-pressed",String(pinned));
      };
      this.host.registerEvent(leaf.on("pinned-change",updatePin));
      this.host.updatePin=updatePin;
      updatePin();
    } else {
      this.host.modalEl.addClass("nl-modal");
      this.host.setTitle("Note Lens");
    }
    root.addClass("nl-root");
    const bar = root.createDiv({cls:"nl-bar"});
    const badge = bar.createSpan({cls:"nl-local",attr:{title:"Only 127.0.0.1"}});
    setIcon(badge.createSpan({cls:"nl-icon"}), "hard-drive");
    badge.createSpan({text:"Local"});
    this.provider = bar.createEl("select",{cls:"dropdown",attr:{"aria-label":"Provider"}});
    for (const [key, info] of Object.entries(PROVIDERS)) option(this.provider,key,info.name);
    this.provider.value = this.settings.provider;
    this.provider.onchange = () => {
      this.settings.provider = this.provider.value;
      this.plugin.persist();
      this.refresh();
    };
    this.model = bar.createEl("select",{cls:"dropdown nl-model",attr:{"aria-label":"Model"}});
    this.model.onchange = () => this.remember();
    this.reload = button(bar, "refresh-cw", "Refresh models", () => this.refresh(), "clickable-icon", true);

    const head = root.createDiv({cls:"nl-head"});
    this.scopeSelect = head.createEl("select",{cls:"dropdown",attr:{"aria-label":"Search scope"}});
    option(this.scopeSelect,"notes","Selected notes");
    option(this.scopeSelect,"vault","Entire vault");
    this.scopeSelect.value = this.vaultMode ? "vault" : "notes";
    this.scopeSelect.onchange = () => {
      this.vaultMode = this.scopeSelect.value === "vault";
      this.alert.empty();
      this.paintSources();
      this.emptyChat();
      this.sync();
    };
    this.count = head.createSpan({cls:"nl-muted"});
    this.addBtn = button(head,"plus","Add note",()=>new NotePicker(this.app,this).open(),"nl-quiet");
    this.build = button(head,"database","Update index",()=>this.ask("build"),"nl-quiet");
    this.status = root.createDiv({cls:"nl-index-info"});
    this.report = root.createDiv({cls:"nl-report"});
    this.chips = root.createDiv({cls:"nl-chips"});
    this.alert = root.createDiv({cls:"nl-alert",attr:{role:"status"}});
    this.log = root.createDiv({cls:"nl-log"});
    this.paintSources();
    this.emptyChat();

    const form = root.createDiv({cls:"nl-form"});
    this.input = form.createEl("textarea",{attr:{rows:"2", maxlength:"4000",placeholder:"Ask about your sources…","aria-label":"Question"}});
    this.input.value = this.preset || "";
    this.input.onkeydown = e => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        if (!this.running && !this.send.disabled) this.ask();
      }
    };
    const foot = form.createDiv({cls:"nl-foot"});
    this.clear = button(foot, "rotate-ccw", "Clear chat", () => this.emptyChat(), "nl-quiet");
    this.hint = foot.createSpan({cls:"nl-muted", text:"Shift + Enter for a new line"});
    this.find = button(foot, "search", "Search", () => this.ask("search"));
    this.send = button(foot, "arrow-up", "Ask", () => this.ask(), "mod-cta");
    this.stop = button(foot, "square", "Stop", () => this.job?.abort(), "mod-warning");
    this.refresh();
    if (!this.sidebar) this.input.focus();
  }

  indexState(state) {
    if (!this.vaultMode || this.closed) return;
    this.status.empty();
    if (state.label==="Index cleared") this.report.empty();
    this.status.createSpan({text:state.label});
    this.status.title=state.error||state.label;
    if (state.total) {
      const meter=this.status.createEl("progress");
      meter.max=state.total;
      meter.value=state.n;
    }
    if (state.error) this.status.createDiv({cls:"nl-over",text:state.error});
    if (state.issues) {
      this.count.setText(state.files+" files");
      this.report.empty();
      if (state.issues.length) {
        const details=this.report.createEl("details");
        details.createEl("summary",{text:state.issues.length+" file"+(state.issues.length===1?"":"s")+" skipped or partially indexed"});
        for (const record of state.issues) details.createDiv({text:record.path+" — "+record.issue});
      }
    }
  }
  server() {
    const provider = this.provider.value;
    return {provider, port:this.settings[provider]};
  }
  remember() {
    this.settings[this.provider.value + "Model"] = this.model.value;
    this.plugin.persist();
  }
  async refresh() {
    if (this.running) return;
    this.lookup?.abort();
    const lookup = this.lookup = new AbortController();
    this.model.empty();
    this.alert.empty();
    option(this.model,"","Looking for models…");
    this.sync();
    const server = this.server();
    try {
      const names = await models(server,lookup.signal);
      if (lookup.signal.aborted) return;
      if (!names.length) throw new Error("No local chat models found. Load a model, then refresh.");
      this.model.empty();
      for (const name of names) option(this.model,name,name);
      const preferred = this.settings[server.provider+"Model"];
      this.model.value = names.includes(preferred) ? preferred : (names.find(n => /^gemma4:12b$/i.test(n)) || names[0]);
    } catch (err) {
      if (lookup.signal.aborted) return;
      this.model.empty();
      option(this.model,"","No model");
      this.alert.setText(err.message);
    } finally {
      if (!lookup.signal.aborted) this.sync();
    }
  }
  sync() {
    const busy = !!this.running;
    this.provider.disabled = this.reload.disabled = this.clear.disabled = this.addBtn.disabled = busy;
    this.model.disabled = busy || !this.model.value;
    this.scopeSelect.disabled = this.build.disabled = this.find.disabled = busy;
    this.find.hidden = !this.vaultMode || busy;
    this.send.disabled = busy || !this.model.value || (!this.vaultMode && (!this.sources.length || this.total() > this.settings.limit));
    this.input.placeholder = this.vaultMode ? "Ask a question or search by meaning…" : "Ask about your sources…";
    this.input.readOnly = busy;
    this.send.hidden = busy;
    this.stop.hidden = !busy;
    this.clear.hidden = !this.log.querySelector(".nl-turn");
    this.chips.querySelectorAll("button").forEach(b => b.disabled = busy);
    this.log.querySelectorAll(".nl-task").forEach(b => b.disabled = busy);
    this.hint.setText(busy ? "Working locally…" : this.vaultMode ? "" : "Shift + Enter for a new line");
  }
  total() { return this.sources.reduce((n,s) => n+s.text.length,0); }
  paintSources() {
    this.chips.empty();
    this.report.empty();
    this.status.empty();
    this.addBtn.hidden = this.vaultMode;
    this.build.hidden = !this.vaultMode;
    this.count.removeClass("nl-over");
    if (this.vaultMode) {
      const n = eligible(this.app.vault,this.settings.exclusions,this.plugin.index.reader).length;
      this.count.setText(n.toLocaleString()+(n===1?" file":" files"));
      this.indexState(this.plugin.jobs.state);
      return;
    }
    const over = this.total() > this.settings.limit;
    this.count.setText(this.total().toLocaleString() + " / " + this.settings.limit.toLocaleString() + " characters");
    this.count.toggleClass("nl-over",over);
    this.sources.forEach((source,i) => {
      const chip = this.chips.createDiv({cls:"nl-chip"});
      const name = source.path.replace(/\.md$/i,"");
      const label = "["+(i+1)+"] " + name + (source.selection ? " · Selection" : "");
      const preview = button(chip,source.selection ? "text-select" : "file-text",label,()=>{
        const view = new Modal(this.app);
        view.setTitle(label);
        view.contentEl.createDiv({cls:"nl-preview",text:source.text});
        view.open();
      },"nl-source");
      preview.title = "Preview " + label;
      button(chip,"x","Remove "+name,()=>{
        this.sources.splice(i,1);
        this.changed();
      },"clickable-icon",true);
    });
    if (over) this.chips.createDiv({cls:"nl-over",text:"Remove a note, use a shorter selection or increase the character limit in settings."});
  }
  add(source) {
    if (!source.text.trim()) return new Notice("That note is empty.");
    if (this.sources.some(s=>s.path===source.path)) return;
    this.sources.push(source);
    this.changed();
  }
  changed() {
    if (this.turns.length) new Notice("Sources changed. Started a fresh chat.");
    this.paintSources();
    this.emptyChat();
    this.sync();
  }
  emptyChat(focus=true) {
    this.turns = [];
    this.log.empty();
    const empty = this.log.createDiv({cls:"nl-empty"});
    if (this.vaultMode) {
      setIcon(empty.createDiv({cls:"nl-vault-icon"}),"library-big");
      empty.createEl("h3",{text:"Ask your vault"});
      empty.createDiv({cls:"nl-intro",text:"Search shows matching passages. Ask uses those passages to write a cited answer."});
      empty.createDiv({cls:"nl-muted nl-disclosure",text:"Included "+(this.settings.attachments?"note and attachment text":"Markdown")+" goes to Ollama ("+this.settings.embedding+"). Set excluded paths in Note Lens settings."});
    } else {
    empty.createEl("h3",{text:this.sources.length ? "What would you like to know?" : "Choose a note to begin"});
    empty.createDiv({cls:"nl-muted",text:this.sources.length ?
      "Click a source to preview its text. Changing sources clears the chat." :
      "Add a note above, or open Note Lens from a selection."});
    if (this.sources.length) {
      const grid = empty.createDiv({cls:"nl-grid"});
      for (const [icon, name, prompt] of tasks) button(grid, icon, name, () => {
        this.input.value = prompt;
        this.input.focus();
      },"nl-task");
    }
    }
    if (this.input) {
      this.clear.hidden = true;
      if (focus) this.input.focus();
    }
  }

  showMatches(row,sources,expanded) {
    const details = row.createEl("details",{cls:"nl-matches"});
    details.open = expanded;
    details.createEl("summary",{text:sources.length+" matching "+(sources.length===1?"passage":"passages")});
    sources.forEach((source,i)=>{
      const title = "["+(i+1)+"] "+source.path+" · "+locationText(source);
      const card = details.createDiv({cls:"nl-match"});
      const preview = button(card,"file-text",title,()=>{
        const view = new Modal(this.app);
        view.setTitle(title);
        view.contentEl.createDiv({cls:"nl-preview",text:source.text});
        const native = /\.(?:pdf|md|canvas|png|jpg|jpeg|webp)$/i.test(source.path);
        button(view.contentEl,"external-link",native?"Open source":"Show in folder",async()=>{
          const file = this.app.vault.getAbstractFileByPath(source.path);
          if (!file || !file.extension) return new Notice("This file moved or was removed.");
          try {
            if (!native) {
              const path=this.app.vault.adapter.getFullPath(file.path);
              require("electron").shell.showItemInFolder(path);
              return;
            }
            if (source.page) await this.app.workspace.openLinkText(file.path+"#page="+source.page,"","tab");
            else await this.app.workspace.getLeaf("tab").openFile(file,{eState:{line:source.line-1}});
            view.close();
            if (!this.sidebar) this.host.close();
          } catch { new Notice("Could not open this file."); }
        });
        view.open();
      },"nl-quiet");
      preview.title = "Preview "+title;
      card.createDiv({cls:"nl-snippet",text:source.text.replace(/\s+/g," ").trim().slice(0,240)});
    });
  }

  async ask(mode="ask") {
    if (this.running || (mode==="ask" && this.send.disabled)) return;
    const prompt = this.input.value.trim();
    if (!prompt && mode!=="build") return this.input.focus();
    const server = this.server();
    const model = this.model.value;
    this.alert.empty();
    this.running = true;
    this.job = new AbortController();
    const signal = this.job.signal;
    this.sync();
    let row;
    let sources = this.sources.slice();
    let response = "";
    try {
      if (this.vaultMode) {
        this.hint.setText("Updating index…");
        const index=this.plugin.index;
        const ready=await this.plugin.jobs.ensure(signal,mode==="build");
        if (mode==="build") {
          new Notice("Local index updated.");
          return;
        }
        this.hint.setText("Finding passages…");
        const embed=await embedder(this.settings.ollama,this.settings.embedding,signal);
        if (embed.id!==ready.id) throw new Error("Embedding model changed. Repeat your question.");
        const records=ready.records || await index.store.read();
        signal.throwIfAborted();
        const previous = mode==="ask" ? this.turns.at(-1)?.prompt : "";
        sources = await index.search(records,embed,prompt,this.settings.limit,signal,previous);
      }
      signal.throwIfAborted();
      this.log.querySelector(".nl-empty")?.remove();
      row = this.log.createDiv({cls:"nl-turn"});
      row.createDiv({cls:"nl-question",text:prompt});
      if (this.vaultMode) this.showMatches(row,sources,mode==="search");
      if (mode==="search") {
        row.scrollIntoView({block:"start"});
        return;
      }
      // Vault citations are numbered per turn. Only carry over the previous
      // question, never previous answers with now-invalid source numbers.
      const prior = this.turns.at(-1)?.prompt;
      const request = this.vaultMode && prior ?
        "Previous question for context only: "+prior.slice(0,500)+"\nCurrent request: "+prompt : prompt;
      const conversation = messages(sources,this.vaultMode ? [] : this.turns,request,this.settings.limit);
      this.input.value = "";
      this.hint.setText("Generating locally…");
      row.createDiv({cls:"nl-author",text:PROVIDERS[server.provider].name+" · "+model});
      const answer = row.createDiv({cls:"nl-answer",text:"Waiting for the model…"});
      this.log.scrollTop = this.log.scrollHeight;
      const result = await chat(server,model,conversation,signal,fragment => {
        if (signal.aborted) return;
        const follow = this.log.scrollHeight - this.log.scrollTop - this.log.clientHeight < 65;
        response += fragment;
        answer.setText(response);
        if (follow) this.log.scrollTop = this.log.scrollHeight;
      });
      if (signal.aborted) throw new Error("Stopped");
      if (!response.trim()) throw new Error("The model returned a blank response.");
      if (result.limit) row.createDiv({cls:"nl-over",text:"Output limit reached. This answer may be incomplete."});
      this.turns.push({prompt,answer:response});
      const actions = row.createDiv({cls:"nl-actions"});
      button(actions,"copy","Copy",async()=>{
        try { await navigator.clipboard.writeText(response); new Notice("Answer copied."); }
        catch { new Notice("Could not copy. Select the answer and copy it manually."); }
      },"nl-quiet");
      const save = button(actions,"file-plus","Save as new note",async()=>{
        save.disabled = true;
        try {
          const file = await this.saveAnswer(prompt,response,model,sources);
          new Notice("Saved " + file.path);
          save.setText("Saved");
        } catch (err) { new Notice("Could not save. " + err.message); save.disabled = false; }
      },"nl-quiet");
      if (this.log.scrollHeight-this.log.scrollTop-this.log.clientHeight < 120) this.log.scrollTop = this.log.scrollHeight;
    } catch (err) {
      if (this.closed) return;
      row?.remove();
      this.input.value = prompt;
      if (!this.log.querySelector(".nl-turn")) this.emptyChat();
      this.alert.setText(signal.aborted ? "Stopped. Your question is ready to edit." : err.message);
    } finally {
      this.running = false;
      if (!this.closed) { this.sync(); if (!this.sidebar) this.input.focus(); }
    }
  }

  async saveAnswer(prompt,response,model,sources) {
    const vault = this.app.vault;
    const stem = "Note Lens " + new Date().toISOString().slice(0,19).replace(/[T:]/g,"-");
    let name = stem+".md";
    for (let i=2; vault.getAbstractFileByPath(name); i++) name = stem+"-"+i+".md";
    // Disable image/transclusion and raw HTML openers in generated Markdown.
    const clean = text => text.replace(/</g,"&lt;").replace(/!\[/g,"&#33;[");
    const refs = sources.map((s,i)=>"- ["+(i+1)+"] " + clean(s.path) + (s.line?" · "+locationText(s):s.selection?" (selection)":""));
    const content = ["# Note Lens", clean(prompt), clean(response), "## Sources", refs.join("\n"), "Model · "+clean(model)].join("\n\n");
    return vault.create(name, content+"\n");
  }
  onClose() {
    this.closed = true;
    this.job?.abort();
    this.lookup?.abort();
    this.turns = [];
    this.sources = [];
    this.contentEl.empty();
    this.plugin.panels.delete(this);
  }
}

class LensModal extends Modal {
  constructor(plugin,initial,preset,vaultMode) {
    super(plugin.app);
    this.panel=new LensPanel(plugin,this,initial,preset,vaultMode);
  }
  onOpen() { this.panel.onOpen(); }
  onClose() {
    this.panel.onClose();
    if (this.panel.plugin.lens===this) this.panel.plugin.lens=null;
  }
}

class LensSidebar extends ItemView {
  constructor(leaf,plugin) {
    super(leaf);
    this.plugin=plugin;
  }
  getViewType() { return SIDEBAR; }
  getDisplayText() { return "Note Lens"; }
  getIcon() { return "book-open-check"; }
  async onOpen() {
    this.contentEl.empty();
    this.panel=new LensPanel(this.plugin,this,null,"",true,true);
    this.panel.onOpen();
    // Obsidian floats its status bar over the workspace on some themes.
    const el=this.contentEl;
    const win=el.ownerDocument.defaultView;
    const bar=el.ownerDocument.querySelector(".status-bar");
    const observer=new win.ResizeObserver(()=>this.onResize());
    observer.observe(el);
    if (bar) observer.observe(bar);
    this.register(()=>observer.disconnect());
    this.registerEvent(this.app.workspace.on("layout-change",()=>this.onResize()));
    this.onResize();
  }
  onResize() {
    const el=this.contentEl;
    if (!el?.isConnected || !el.clientWidth) return;
    const box=el.getBoundingClientRect();
    const bar=el.ownerDocument.querySelector(".status-bar")?.getBoundingClientRect();
    const overlaps=bar && bar.height && bar.left<box.right && bar.right>box.left &&
      bar.top<box.bottom && bar.bottom>=box.bottom-1;
    const inset=overlaps ? Math.ceil(box.bottom-bar.top) : 0;
    if (this.inset!==inset) {
      this.inset=inset;
      el.style.setProperty("--nl-status-inset",inset+"px");
    }
  }
  async onClose() { this.panel?.onClose(); }
}

class LensSettings extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }
  // Older versions render the same rows imperatively.
  display() {
    const el = this.containerEl;
    el.empty();
    for (const group of this.getSettingDefinitions()) {
      new Setting(el).setName(group.heading).setHeading();
      for (const item of group.items) {
        item.render(new Setting(el).setName(item.name).setDesc(item.desc));
      }
    }
  }
  getSettingDefinitions() {
    const connection = [];
    const search = [];
    const row = (items, name, desc, render) => items.push({name, desc, render});
    const numeric = (key,name,desc,parse) => {
      row(connection, name, desc, setting=>{
        setting.addText(field=>{
          field.setValue(String(this.plugin.settings[key]));
          field.inputEl.type = "number";
          field.inputEl.onchange = () => {
            try {
              this.plugin.settings[key] = parse(field.getValue());
              this.plugin.persist();
              if (key==="ollama") this.plugin.indexSettingsChanged();
            } catch (e) {
              new Notice(e.message);
              field.setValue(String(this.plugin.settings[key]));
            }
          };
        });
      });
    };
    for (const [key,info] of Object.entries(PROVIDERS))
      numeric(key, info.name+" port", "Use a trusted local model on 127.0.0.1. Default port is "+info.port+".",portNumber);
    numeric("limit","Source character limit","Applies to all sources combined. Match your model’s context window. Vault search fits passages within this budget.",value=>{
      const n=Number(value);
      if (!Number.isInteger(n)||n<500||n>500000) throw new Error("Enter 500 to 500,000 characters.");
      return n;
    });
    row(search, "Background indexing", "Update the local index after Obsidian opens and when files change. Uses Ollama on this computer. When off, searches can still update the index.", setting=>{
      setting.addToggle(toggle=>{
        this.backgroundToggle=toggle;
        toggle.setValue(this.plugin.settings.background).onChange(value=>{
          this.plugin.settings.background=value;
          this.plugin.persist();
          this.plugin.jobs.reconfigure();
        });
      });
    });
    row(search, "Embedding model", "Ollama creates the index even when llama.cpp answers. Changing models rebuilds the index.", setting=>{
      setting.addDropdown(field=>{
        field.addOption("bge-m3:latest","BGE-M3").addOption("nomic-embed-text:latest","Nomic Embed Text");
        field.setValue(this.plugin.settings.embedding).onChange(value=>{
          this.plugin.settings.embedding = value;
          this.plugin.indexSettingsChanged();
          this.plugin.persist();
        });
      });
    });
    row(search, "Index attachments", "Include PDFs, DOCX, PPTX, XLSX, TXT, CSV, TSV and Canvas text. Changes apply on the next index update.", setting=>{
      setting.addToggle(toggle=>{
        toggle.setValue(this.plugin.settings.attachments).onChange(value=>{
          this.plugin.settings.attachments=value;
          this.plugin.indexSettingsChanged();
          this.plugin.persist();
        });
      });
    });
    if (process.platform==="darwin") row(search, "Recognize text with macOS Vision", "With attachment indexing on, read images and PDF pages without a text layer. Runs locally and can slow down searches.", setting=>{
      setting.addToggle(toggle=>{
        toggle.setValue(this.plugin.settings.ocr).onChange(value=>{
          this.plugin.settings.ocr=value;
          this.plugin.indexSettingsChanged();
          this.plugin.persist();
        });
      });
    });
    row(search, "Exclude from vault search", "One vault-relative folder or file path per line, such as Private or Drafts/Plan.md. Removed from the index on the next update.", setting=>{
      setting.addTextArea(field=>{
        field.inputEl.rows=4;
        field.setValue(this.plugin.settings.exclusions).onChange(value=>{
          this.plugin.settings.exclusions=value;
          this.plugin.indexSettingsChanged();
          this.plugin.persist();
        });
      });
    });
    row(search, "Clear local index", "Clear the index for this vault on this device and turn off background indexing. A vault search can rebuild it.", setting=>{
      setting.addButton(btn=>{
        btn.setButtonText("Clear index").onClick(async()=>{
          if ([...this.plugin.panels].some(panel=>panel.running)) return new Notice("Stop the current operation first.");
          btn.setDisabled(true);
          try {
            this.plugin.settings.background=false;
            this.backgroundToggle?.setValue(false);
            this.plugin.persist();
            await this.plugin.jobs.clear();
            new Notice("Index cleared. The next vault search will rebuild it.");
          } catch (err) { new Notice(err.message); }
          finally { btn.setDisabled(false); }
        });
      });
    });
    return [
      {type:"group", heading:"Local models", items:connection},
      {type:"group", heading:"Vault search", items:search},
    ];
  }
}

module.exports = class NoteLens extends Plugin {
  async onload() {
    this.panels=new Set();
    const saved = await this.loadData() || {};
    this.settings = {...defaults};
    if (Object.hasOwn(PROVIDERS,saved.provider)) this.settings.provider = saved.provider;
    for (const key of Object.keys(PROVIDERS)) {
      try { this.settings[key] = portNumber(saved[key]); } catch { /* Keep the default for a missing or invalid port. */ }
      if (typeof saved[key+"Model"] === "string") this.settings[key+"Model"] = saved[key+"Model"];
    }
    if (Number.isInteger(saved.limit) && saved.limit>=500 && saved.limit<=500000) this.settings.limit = saved.limit;
    if (saved.embedding==="nomic-embed-text:latest") this.settings.embedding=saved.embedding;
    if (typeof saved.exclusions==="string") this.settings.exclusions=saved.exclusions;
    this.settings.attachments=saved.attachments!==false;
    this.settings.ocr=saved.ocr===true;
    this.settings.background=saved.background!==false;
    const vault = this.app.vault;
    this.index = new VaultIndex(vault,new IndexStore(vault.adapter.getBasePath()),new AttachmentReader(vault,this.settings));
    const status=this.addStatusBarItem();
    status.addClass("mod-clickable");
    status.setText("Note Lens");
    status.title="Open Note Lens sidebar";
    this.registerDomEvent(status,"click",()=>this.openSidebar());
    this.jobs=new BackgroundIndex(this.index,this.settings,embedder,state=>{
      status.setText("Note Lens · "+state.label);
      status.title=state.error||"Open Note Lens sidebar";
      for (const panel of this.panels) panel.indexState(state);
    });
    this.registerView(SIDEBAR,leaf=>new LensSidebar(leaf,this));
    this.addCommand({id:"open-sidebar",name:"Open sidebar",callback:()=>this.openSidebar()});
    this.addCommand({id:"pin-sidebar",name:"Pin to sidebar",callback:()=>this.openSidebar(true)});
    this.app.workspace.onLayoutReady(()=>{
      if (this.unloaded) return;
      for (const event of ["create","modify","delete","rename"]) {
        this.registerEvent(vault.on(event,(file,oldPath)=>this.jobs.changed(file,event==="rename"?oldPath:null)));
      }
      this.jobs.start();
    });
    this.addCommand({id:"ask-vault",name:"Ask entire vault",callback:()=>this.openLens("",null,null,true)});
    this.addSettingTab(new LensSettings(this.app,this));
    this.addRibbonIcon("book-open-check","Open Note Lens sidebar",()=>this.openSidebar());
    this.addCommand({id:"ask", name:"Ask about notes", callback:()=>this.openLens()});
    this.addCommand({id:"summary", name:"Summarize note or selection", callback:()=>this.openLens(tasks[0][2])});
    this.addCommand({id:"tasks", name:"Extract action items", callback:()=>this.openLens(tasks[1][2])});
    this.registerEvent(this.app.workspace.on("editor-menu",(menu,editor,view)=>{
      if (view.file?.extension === "md") menu.addItem(item=>item.setTitle("Ask Note Lens").setIcon("book-open-check").onClick(()=>this.openLens("",view,editor)));
    }));
  }
  indexSettingsChanged() {
    for (const panel of this.panels) {
      if (!panel.vaultMode) continue;
      panel.job?.abort();
      panel.paintSources();
      if (!panel.turns.length && !panel.running && panel.log.querySelector(".nl-empty")) panel.emptyChat(false);
    }
    this.jobs.reconfigure();
  }
  async openSidebar(pin=false) {
    if (this.opening) return this.opening;
    this.opening=this.revealSidebar(pin);
    try { await this.opening; }
    catch (err) { new Notice("Could not open Note Lens. "+err.message); }
    finally { this.opening=null; }
  }
  async revealSidebar(pin) {
    const workspace=this.app.workspace;
    let leaf=workspace.getLeavesOfType(SIDEBAR)[0];
    if (!leaf) {
      leaf=workspace.getRightLeaf(false);
      if (!leaf) throw new Error("Right sidebar unavailable.");
      await leaf.setViewState({type:SIDEBAR,active:true});
      pin=true;
    }
    if (pin) leaf.setPinned(true);
    await workspace.revealLeaf(leaf);
    leaf.view.updatePin?.();
    leaf.view.panel?.input?.focus();
  }
  async openLens(preset="",view=this.app.workspace.getActiveViewOfType(MarkdownView),editor=view?.editor,vaultMode=false) {
    if (this.lens) return;
    let initial;
    try {
      const file = view?.file;
      if (file?.extension === "md") {
        const reading = view.getMode?.() === "preview";
        let selection = "";
        if (reading) {
          const range = view.contentEl?.ownerDocument.getSelection();
          if (range && view.contentEl.contains(range.anchorNode) && view.contentEl.contains(range.focusNode)) {
            selection = range.toString();
          }
        } else {
          selection = editor?.getSelection() || "";
        }
        const text = selection || (reading || !editor ? await this.app.vault.cachedRead(file) : editor.getValue());
        if (text.trim()) initial = snapshot(file,text,!!selection);
        else if (selection) return new Notice("Select text with some content.");
      }
      if (this.lens || this.unloaded) return;
      this.lens = new LensModal(this,initial,preset,vaultMode);
      this.lens.open();
    } catch (err) { this.lens = null; new Notice("Could not open Note Lens. "+err.message); }
  }
  persist() {
    this.saveData(this.settings).catch(()=>new Notice("Could not save Note Lens preferences."));
  }
  onunload() {
    this.unloaded = true;
    this.lens?.close();
    for (const panel of this.panels) panel.onClose();
    this.jobs?.close().catch(()=>{});
  }
};
