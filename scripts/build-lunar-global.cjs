'use strict';
// Convert FnCal's MIT-licensed ES module lunar helper into a classic script
// for the sandboxed renderer (file:// ES modules are unnecessarily fragile).
const fs = require('node:fs');
const path = require('node:path');
const srcPath = path.join(__dirname, '..', 'src', 'renderer', 'vendor', 'lunar-core.js');
const outPath = path.join(__dirname, '..', 'src', 'renderer', 'vendor', 'lunar-core.global.js');
const src = fs.readFileSync(srcPath, 'utf8');
const names = [...src.matchAll(/^export (?:const|function)\s+([A-Za-z0-9_$]+)/gm)].map((m) => m[1]);
const body = src.replace(/^export\s+/gm, '');
const out = [
  '/* Generated from FnCal lunar-core.js (MIT); see FnCal-LICENSE.txt. */',
  '(function (global) {',
  "'use strict';",
  body,
  `global.FnCalLunar = Object.freeze({ ${names.join(', ')} });`,
  '})(typeof window !== "undefined" ? window : globalThis);',
  '',
].join('\n');
fs.writeFileSync(outPath, out, 'utf8');
console.log(`Wrote ${outPath} (${names.length} exports)`);
