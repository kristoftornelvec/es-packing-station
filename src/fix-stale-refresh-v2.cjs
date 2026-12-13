'use strict';
// Usage: node .\fix-stale-refresh-v2.cjs .\App.jsx
// Makes App.fixed.jsx; does not modify App.jsx.
const fs = require('node:fs');
const path = require('node:path');
const file = process.argv[2];
if (!file) { console.error('Usage: node fix-stale-refresh-v2.cjs App.jsx'); process.exit(2); }
const original = fs.readFileSync(file, 'utf8');
let source = original;
function replaceOnce(pattern, replacement, label) {
  const hits = [...source.matchAll(new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g'))];
  if (hits.length !== 1) throw new Error(`${label}: expected exactly one match, found ${hits.length}. App.jsx unchanged.`);
  source = source.replace(pattern, replacement);
}
if (source.includes('orderGenerationRef.current += 1')) {
  console.error('Generation guard already present. No changes made.'); process.exit(1);
}
replaceOnce(/(refreshPendingRef\s*=\s*useRef\(false\)\s*,)/, '$1 orderGenerationRef = useRef(0),', 'generation ref');
replaceOnce(/(fetchingRef\.current\s*=\s*true\s*;)(\s*try\s*\{\s*const docs\s*=\s*await api\(['"]\/api\/orders['"]\)\s*;)/,
  '$1\n const requestGeneration = orderGenerationRef.current;$2', 'refresh start');
replaceOnce(/if\s*\(busyRef\.current\)\s*refreshPendingRef\.current\s*=\s*true\s*;\s*else\s*\{\s*setOrders\(Array\.isArray\(docs\)\s*\?\s*docs\.map\(normalize\)\s*:\s*\[\]\)\s*;\s*setSyncError\(['"]['"]\)\s*;\s*setLastSync\(new Date\(\)\)\s*;\s*\}/,
  `if (busyRef.current || requestGeneration !== orderGenerationRef.current) {\n   refreshPendingRef.current = true;\n } else {\n   setOrders(Array.isArray(docs) ? docs.map(normalize) : []);\n   setSyncError(''); setLastSync(new Date());\n }`, 'refresh result guard');
replaceOnce(/(const mutate\s*=\s*async\s*\([^)]*\)\s*=>\s*\{[\s\S]*?)(busyRef\.current\s*=\s*true\s*;\s*setBusy\(true\)\s*;)/,
  '$1orderGenerationRef.current += 1;\n $2', 'mutation invalidation');
const output = path.join(path.dirname(path.resolve(file)), 'App.fixed.jsx');
fs.writeFileSync(output, source, 'utf8');
console.log(`Success: ${output}`);
console.log('Original App.jsx was not modified.');
