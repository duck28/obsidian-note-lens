const fs = require("node:fs");
const path = require("node:path");
const read = name => fs.readFileSync(path.join(__dirname, "..", "src", name + ".js"), "utf8");
let bundled = read("plugin");
for (const name of ["local", "search", "attachments", "background"]) {
  const target = 'require("./' + name + '")';
  if (!bundled.includes(target)) throw new Error("Missing import " + target);
  bundled = bundled.replace(target, () =>
    '(() => {\nconst module = { exports: {} };\n' + read(name) + '\nreturn module.exports;\n})()');
}
fs.writeFileSync(path.join(__dirname, "..", "main.js"), "// Generated from src/ by npm run build\n" + bundled);
