'use strict';
// Usage: node fix-edit-button-spacing.cjs App.jsx
// Creates App.spacing-fixed.jsx without modifying App.jsx.
const fs = require('node:fs');
const path = require('node:path');
const input = process.argv[2];
if (!input) { console.error('Usage: node fix-edit-button-spacing.cjs App.jsx'); process.exit(2); }
let src = fs.readFileSync(input, 'utf8');
const badge = "{o.status === 'to_pack' ? 'Att packa' : o.status === 'packing' ? o.assigned_to || 'Pågår' : '✓ Klar'}</span>";
const badgeAt = src.indexOf(badge);
const editAt = src.indexOf("startEdit(o)");
if (badgeAt < 0 || editAt < 0 || Math.abs(editAt - badgeAt) > 1200) throw Error('Could not locate the adjacent Ändra and Att packa controls. Original unchanged.');
const buttonStart = src.lastIndexOf("{o.status === 'to_pack' && <button", editAt);
const buttonEnd = src.indexOf('</button>}', editAt) + '</button>}'.length;
const badgeSpanStart = src.lastIndexOf('<span className=', Math.min(badgeAt, buttonStart));
if (buttonStart < 0 || buttonEnd < editAt || badgeSpanStart < 0 || badgeSpanStart < buttonStart - 500) throw Error('Unexpected markup. Original unchanged.');
const badgeOpen = src.slice(badgeSpanStart, src.indexOf('>', badgeSpanStart) + 1);
if (!badgeOpen.includes('rounded-full') || !badgeOpen.includes("o.status === 'to_pack'")) throw Error('Expected amber status badge not found. Original unchanged.');
const button = src.slice(buttonStart, buttonEnd);
const styled = button.replace(/className="[^"]*"/, 'className="shrink-0 inline-flex items-center justify-center px-3 py-1 rounded-lg border-2 border-red-400 bg-red-100 text-red-900 text-xs font-extrabold shadow-sm hover:bg-red-200 hover:border-red-600 hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 transition-all disabled:opacity-40 disabled:cursor-not-allowed"');
const from = Math.min(buttonStart, badgeSpanStart);
const to = Math.max(buttonEnd, badgeAt + badge.length);
const between = src.slice(from, to);
if (!between.includes(button) || !between.includes(badge)) throw Error('Unable to isolate controls. Original unchanged.');
// Two siblings in a gap-2 flex wrapper: the amber badge cannot paint behind the red button.
const replacement = `<span className="inline-flex items-center gap-2 shrink-0">${styled}${badgeOpen}${badge}</span>`;
src = src.slice(0, from) + replacement + src.slice(to);
const output = path.join(path.dirname(path.resolve(input)), 'App.spacing-fixed.jsx');
fs.writeFileSync(output, src, 'utf8');
console.log(`Created ${output}`);
console.log('Original App.jsx unchanged.');
