'use strict';
// node swap-edit-button.cjs App.jsx
const fs = require('node:fs');
const path = require('node:path');
const input = process.argv[2];
if (!input) { console.error('Usage: node swap-edit-button.cjs App.jsx'); process.exit(2); }
let src = fs.readFileSync(input, 'utf8');
const start = src.indexOf("{o.status === 'to_pack' ? 'Att packa'");
const end = src.indexOf("{isEditLocked(o)", start);
if (start < 0 || end < 0 || end - start > 1800) throw Error('Expected Att packa/Ändra controls not found. Original file unchanged.');
const segment = src.slice(start, end);
const badge = "{o.status === 'to_pack' ? 'Att packa' : o.status === 'packing' ? o.assigned_to || 'Pågår' : '✓ Klar'}</span>";
const button = segment.slice(segment.indexOf("{o.status === 'to_pack' && <button"));
if (!segment.startsWith(badge) || !button.includes('startEdit(o)') || !button.endsWith('</button>}')) throw Error('Unexpected controls. Original file unchanged.');
const improved = button.replace(/className="[^"]*"/, 'className="shrink-0 inline-flex items-center justify-center text-xs font-extrabold px-3 py-1 rounded-lg border-2 border-red-400 bg-red-100 text-red-900 shadow-sm hover:bg-red-200 hover:border-red-600 hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 transition-all disabled:opacity-40 disabled:cursor-not-allowed"');
src = src.slice(0, start) + improved + badge + src.slice(end);
const out = path.join(path.dirname(path.resolve(input)), 'App.updated.jsx');
fs.writeFileSync(out, src);
console.log('Created:', out);
console.log('Original App.jsx unchanged.');
