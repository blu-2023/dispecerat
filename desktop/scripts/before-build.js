// electron-builder only packs files inside desktop/, so copy the shared
// stream proxy in before packaging. main.js looks for it at
// <app>/stream-proxy/server.js. The copy is gitignored.
const fs = require("fs");
const path = require("path");

module.exports = async function beforeBuild() {
  const src = path.resolve(__dirname, "../../stream-proxy/server.js");
  const dir = path.resolve(__dirname, "../stream-proxy");
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(src, path.join(dir, "server.js"));
  console.log(`[before-build] copied ${src}`);
  return true; // keep installing / packing node_modules as usual
};
