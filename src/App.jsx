import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Package, ClipboardList, CheckCircle2, ArrowLeft, User, Search, Upload, AlertCircle, Clock, MapPin, Phone, Check, Play, RotateCcw, X, Layers, ShieldCheck, ChevronDown, Lock, Plus, Trash2, Settings, KeyRound, Scale, Split, Printer } from 'lucide-react';

const PACKER_KEY = 'es_packing_selected_packer_id';
const SESSION_KEY = 'es_packing_session';
const STATUS = { to_pack: 'Att packa', packing: 'Packas nu', done: 'Klar' };
const when = value => { const d = new Date(value); return value && !Number.isNaN(d.getTime()) ? d.toLocaleString('sv-SE', { timeZone: 'Europe/Stockholm', dateStyle: 'short', timeStyle: 'short' }) : '—'; };
const normalize = doc => ({ ...doc, id: String(doc.id), items: (doc.items || []).map((it, i) => ({ ...it, line_uid: it.line_uid || it.id || `${doc.id}_${i}`, picked: !!it.picked })) });
const validWeight = value => {
  const s = String(value).trim().replace(',', '.');
  if (!/^\d+(\.\d{1,3})?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 && n <= 10000 ? n : null;
};
async function api(path, options = {}) {
  const res = await fetch(path, { cache: 'no-store', ...options, headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) } });
  if (res.status === 401) { window.location.assign('/.auth/login/aad?post_login_redirect_uri=/'); throw new Error('Inloggning krävs'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.message || data.error || `HTTP ${res.status}`); e.status = res.status; throw e; }
  return data;
}
function printLabel(order) {
  if (!order?.label_url && !order?.label_base64) return false;
  let url = order.label_url;
  let objectUrl = false;
  if (!url) {
    try {
      const bytes = Uint8Array.from(atob(order.label_base64), c => c.charCodeAt(0));
      url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })); objectUrl = true;
    } catch { return false; }
  }
  const frame = document.createElement('iframe');
  frame.title = 'Fraktsedel'; frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
  frame.onload = () => { try { frame.contentWindow?.focus(); frame.contentWindow?.print(); } catch { window.open(url, '_blank', 'noopener,noreferrer'); } };
  frame.src = url; document.body.appendChild(frame);
  setTimeout(() => { frame.remove(); if (objectUrl) URL.revokeObjectURL(url); }, 120000);
  return true; // Print requested, not physically confirmed.
}
function groupImport(rows) {
  const map = new Map();
  for (const row of rows) {
    const id = String(row?.order_id ?? row?.id ?? '');
    if (!id) continue;
    if (!map.has(id)) map.set(id, {
      id, order_id: row.order_id ?? id, order_number: String(row.order_number || id),
      order_created_utc: row.order_created_utc || new Date().toISOString(),
      recipient_name: row.recipient_name || '', shipping_address_1: row.shipping_address_1 || '',
      shipping_postcode: row.shipping_postcode || '', shipping_city: row.shipping_city || '',
      shipping_country: row.shipping_country || 'SE', recipient_phone: row.recipient_phone || '',
      customer_note: row.customer_note || row.customer_message || '', items: []
    });
    const order = map.get(id);
    const incoming = Array.isArray(row.items) ? row.items : row.product_name || row.sku ? [row] : [];
    for (const item of incoming) order.items.push({
      line_uid: item.line_uid || `${id}_${order.items.length}`,
      sku: item.sku || '-', product_name: item.product_name || 'Okänd produkt',
      quantity_to_pack: Number(item.quantity_to_pack), requires_weight: !!item.requires_weight
    });
  }
  return [...map.values()];
}

export default function App() {
  const [orders, setOrders] = useState([]);
  const [packers, setPackers] = useState([]);
  const [rosterEtag, setRosterEtag] = useState(null);
  const [selectedId, setSelectedId] = useState(() => localStorage.getItem(PACKER_KEY) || '');
  const [session, setSession] = useState(() => sessionStorage.getItem(SESSION_KEY) || '');
  const [admin, setAdmin] = useState(false);
  const [tab, setTab] = useState('overview');
  const [orderId, setOrderId] = useState(null);
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [syncError, setSyncError] = useState('');
  const [lastSync, setLastSync] = useState(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState(null);
  const [packerMenu, setPackerMenu] = useState(false);
  const [challenge, setChallenge] = useState(null);
  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState('');
  const [weightKey, setWeightKey] = useState(null);
  const [weightText, setWeightText] = useState('');
  const [editingAddress, setEditingAddress] = useState(false);
  const [address, setAddress] = useState({});
  const [earlyComplete, setEarlyComplete] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [newName, setNewName] = useState('');
  const [newPin, setNewPin] = useState('');
  const [newPinEnabled, setNewPinEnabled] = useState(false);
  const [editingPinId, setEditingPinId] = useState(null);
  const [editingPin, setEditingPin] = useState('');
  const busyRef = useRef(false);
  const fetchRef = useRef(false);
  const menuRef = useRef(null);
  const notice = useCallback((message, type = 'success') => setToast({ message, type, id: Date.now() }), []);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 4500); return () => clearTimeout(t); }, [toast]);
  useEffect(() => { const click = e => { if (!menuRef.current?.contains(e.target)) setPackerMenu(false); }; document.addEventListener('mousedown', click); return () => document.removeEventListener('mousedown', click); }, []);
  useEffect(() => { setWeightKey(null); setEditingAddress(false); setEarlyComplete(false); }, [orderId]);
  const refreshOrders = useCallback(async (initial = false) => {
    if (fetchRef.current || busyRef.current) return;
    fetchRef.current = true;
    try {
      const docs = await api('/api/orders');
      setOrders(Array.isArray(docs) ? docs.map(normalize) : []);
      setSyncError(''); setLastSync(new Date());
    } catch (e) { setSyncError(e.message); }
    finally { fetchRef.current = false; if (initial) setLoading(false); }
  }, []);
  const refreshPackers = useCallback(async () => {
    try { const data = await api('/api/packers'); setPackers(data.packers || []); setRosterEtag(data._etag || null); }
    catch (e) { setSyncError(e.message); }
  }, []);
  useEffect(() => {
    api('/.auth/me').then(data => setAdmin(!!data?.clientPrincipal?.userRoles?.includes('packadmin'))).catch(() => setAdmin(false));
    refreshOrders(true); refreshPackers();
    const ordersTimer = setInterval(() => { if (document.visibilityState === 'visible') refreshOrders(); }, 10000);
    const packersTimer = setInterval(() => { if (document.visibilityState === 'visible') refreshPackers(); }, 60000);
    const visible = () => { if (document.visibilityState === 'visible') { refreshOrders(); refreshPackers(); } };
    document.addEventListener('visibilitychange', visible);
    return () => { clearInterval(ordersTimer); clearInterval(packersTimer); document.removeEventListener('visibilitychange', visible); };
  }, [refreshOrders, refreshPackers]);
  const selected = packers.find(p => p.id === selectedId);
  const active = orders.find(o => o.id === orderId);
  const counts = useMemo(() => ({ all: orders.length, to_pack: orders.filter(o => o.status === 'to_pack').length, packing: orders.filter(o => o.status === 'packing').length, done: orders.filter(o => o.status === 'done').length }), [orders]);
  const visible = useMemo(() => orders.filter(o => {
    if (filter !== 'all' && o.status !== filter) return false;
    const q = search.toLowerCase().trim();
    return !q || [o.order_number, o.recipient_name, o.shipping_city, o.assigned_to, ...(o.items || []).flatMap(it => [it.sku, it.product_name])].some(s => String(s || '').toLowerCase().includes(q));
  }), [orders, filter, search]);
  const selectPacker = async (packer, enteredPin = '') => {
    try {
      const result = await api('/api/packers/select', { method: 'POST', body: JSON.stringify({ packerId: packer.id, pin: enteredPin }) });
      setSelectedId(result.packer.id); setSession(result.session);
      localStorage.setItem(PACKER_KEY, result.packer.id); sessionStorage.setItem(SESSION_KEY, result.session);
      setChallenge(null); setPin(''); setPinError(''); setPackerMenu(false);
      notice(`Aktiv packare: ${result.packer.name}`, 'info');
    } catch (e) { setPinError(e.message === 'INVALID_PIN' ? 'Fel PIN-kod.' : e.message); }
  };
  const choosePacker = p => { setPackerMenu(false); if (p.pinEnabled) { setChallenge(p); setPin(''); setPinError(''); } else selectPacker(p); };
  const mutate = async (order, action, changes = {}) => {
    if (busyRef.current) return null;
    if (!session || !selected) { notice('Välj och verifiera aktiv packare först.', 'error'); return null; }
    busyRef.current = true; setBusy(true);
    try {
      const saved = normalize(await api('/api/orders', {
        method: 'POST', headers: { 'x-packer-session': session },
        body: JSON.stringify({ id: order.id, _etag: order._etag, action, ...changes })
      }));
      setOrders(prev => prev.map(o => o.id === saved.id ? saved : o));
      setSyncError(''); return saved;
    } catch (e) {
      notice(e.status === 409 ? 'Konflikt: ordern har ändrats. Uppdaterar...' : e.message, 'error');
      if (e.status === 403 && e.message === 'PACKER_SESSION_REQUIRED') { setSession(''); sessionStorage.removeItem(SESSION_KEY); }
      return null;
    } finally {
      busyRef.current = false; setBusy(false);
      // Refresh after mutation to reconcile all stations, including conflict responses.
      setTimeout(() => refreshOrders(), 0);
    }
  };
  const claim = async (o, takeover = false) => {
    if (o.status === 'done') { setOrderId(o.id); setTab('worker'); return; }
    if (takeover && !window.confirm(`Ta över order #${o.order_number} från ${o.assigned_to}?`)) return;
    const saved = await mutate(o, takeover ? 'takeover' : 'claim');
    if (saved) { setOrderId(saved.id); setTab('worker'); }
  };
  const toggle = async (o, item, picked) => {
    if (picked && item.requires_weight && !validWeight(item.actual_weight_kg ?? '')) { setWeightKey(item.line_uid); setWeightText(''); notice('Ange obligatorisk vikt först.', 'error'); return; }
    await mutate(o, 'update', { items: o.items.map(it => it.line_uid === item.line_uid ? { ...it, picked } : it) });
  };
  const openWeight = async (o, item) => {
    if (item.quantity_to_pack > 1) {
      const id = crypto.randomUUID();
      const items = o.items.flatMap(it => it.line_uid === item.line_uid ? [
        { ...it, quantity_to_pack: it.quantity_to_pack - 1 },
        { ...it, line_uid: id, parent_line_uid: item.line_uid, quantity_to_pack: 1, picked: false, requires_weight: true, actual_weight_kg: null }
      ] : [it]);
      const saved = await mutate(o, 'update', { items });
      if (saved) { setWeightKey(id); setWeightText(''); notice('En artikel har delats ut för vägning.', 'info'); }
    } else { setWeightKey(item.line_uid); setWeightText(item.actual_weight_kg == null ? '' : String(item.actual_weight_kg)); }
  };
  const saveWeight = async (o, item) => {
    const value = validWeight(weightText);
    if (value === null) { notice('Ange giltig vikt i kg, högst tre decimaler.', 'error'); return; }
    const saved = await mutate(o, 'update', { items: o.items.map(it => it.line_uid === item.line_uid ? { ...it, actual_weight_kg: value, requires_weight: true } : it) });
    if (saved) { setWeightKey(null); notice(`Vikt sparad: ${value} kg`); }
  };
  const complete = async (o, force = false) => {
    if ((o.items || []).some(it => it.requires_weight && !validWeight(it.actual_weight_kg ?? ''))) { notice('Obligatoriska vikter saknas.', 'error'); return; }
    const items = force ? o.items.map(it => ({ ...it, picked: true })) : o.items;
    if (items.some(it => !it.picked)) { setEarlyComplete(true); return; }
    const saved = await mutate(o, 'complete', { items });
    if (saved) { setEarlyComplete(false); setOrderId(null); setTab('overview'); notice('Order klar. WooCommerce-synk köad.', 'success'); }
  };
  const saveAddress = async o => {
    const saved = await mutate(o, 'update', { address });
    if (saved) { setEditingAddress(false); notice('Leveransadress uppdaterad.'); }
  };
  const saveRoster = async (list, message) => {
    if (busyRef.current) return false;
    busyRef.current = true; setBusy(true);
    try {
      const data = await api('/api/packers', { method: 'POST', body: JSON.stringify({ packers: list, _etag: rosterEtag }) });
      setPackers(data.packers); setRosterEtag(data._etag); notice(message); return true;
    } catch (e) { notice(e.status === 409 ? 'Packarlistan har ändrats. Laddar om.' : e.message, 'error'); await refreshPackers(); return false; }
    finally { busyRef.current = false; setBusy(false); }
  };
  const addPacker = async e => {
    e.preventDefault(); const name = newName.trim();
    if (!name || packers.some(p => p.name.toLowerCase() === name.toLowerCase())) { notice('Ange ett unikt namn.', 'error'); return; }
    if (newPinEnabled && !/^\d{4}$/.test(newPin)) { notice('PIN måste vara fyra siffror.', 'error'); return; }
    const p = { id: `packer_${crypto.randomUUID().replaceAll('-', '')}`, name, ...(newPinEnabled ? { newPin } : {}) };
    if (await saveRoster([...packers, p], `Lade till ${name}`)) { setNewName(''); setNewPin(''); setNewPinEnabled(false); }
  };
  const changePin = async (id, newValue) => {
    if (newValue !== null && !/^\d{4}$/.test(newValue)) { notice('PIN måste vara fyra siffror.', 'error'); return; }
    if (await saveRoster(packers.map(p => p.id === id ? { ...p, newPin: newValue } : p), 'PIN uppdaterad')) { setEditingPinId(null); setEditingPin(''); }
  };
  const importOrders = async () => {
    if (busy) return;
    try {
      const parsed = JSON.parse(importText);
      const grouped = groupImport(Array.isArray(parsed) ? parsed : [parsed]);
      if (!grouped.length) throw new Error('Inga giltiga orderrader.');
      setBusy(true);
      const result = await api('/api/orders/import', { method: 'POST', body: JSON.stringify(grouped) });
      notice(`Importerade ${result.created}, hoppade över ${result.skipped}, fel ${result.errors.length}.`, result.errors.length ? 'error' : 'success');
      setImportOpen(false); setImportText(''); await refreshOrders();
    } catch (e) { notice(`Importfel: ${e.message}`, 'error'); }
    finally { setBusy(false); }
  };
  const button = 'px-3 py-2 rounded-lg text-xs font-bold border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40';
  const primary = 'px-4 py-2 rounded-lg text-xs font-bold bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-40';
  const card = o => {
    const picked = (o.items || []).filter(it => it.picked).reduce((s, it) => s + it.quantity_to_pack, 0);
    const total = (o.items || []).reduce((s, it) => s + it.quantity_to_pack, 0);
    const other = o.status === 'packing' && o.assigned_to_id !== selectedId;
    return <div key={o.id} className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
      <div className="flex justify-between items-center gap-2"><strong className="text-lg">#{o.order_number || o.id}</strong><span className="text-xs font-bold text-indigo-700">{STATUS[o.status] || o.status}</span></div>
      <div className="text-sm font-semibold">{o.recipient_name}</div>
      <div className="text-xs text-slate-500 flex items-center gap-1"><MapPin size={14}/>{o.shipping_postcode} {o.shipping_city}</div>
      {o.customer_note && <div className="bg-amber-50 border border-amber-200 p-2 rounded-lg text-xs font-bold text-amber-900"><AlertCircle size={14} className="inline mr-1"/>{o.customer_note}</div>}
      <div className="text-xs text-slate-500">{when(o.order_created_utc)} · {picked}/{total} st · {o.assigned_to || 'Ej tilldelad'}</div>
      <div className="space-y-1">{(o.items || []).slice(0, 3).map(it => <div key={it.line_uid} className="flex justify-between text-xs"><span className="truncate">{it.product_name}</span><b>{it.quantity_to_pack}x</b></div>)}</div>
      <div className="flex flex-wrap gap-2 justify-end">
        {o.status === 'to_pack' && <button disabled={busy} onClick={() => claim(o)} className={primary}><Play size={13} className="inline mr-1"/>Plocka order</button>}
        {o.status === 'packing' && <button disabled={busy} onClick={() => claim(o, other)} className={primary}>{other ? 'Ta över / Öppna' : 'Fortsätt packa'}</button>}
        {o.status === 'done' && <><button className={button} disabled={!o.label_url && !o.label_base64} onClick={() => printLabel(o)}><Printer size={13} className="inline mr-1"/>Fraktsedel</button>{admin && <button disabled={busy} className={button} onClick={async () => { if (window.confirm('Öppna klar order igen? WooCommerce påverkas inte.')) { const saved = await mutate(o, 'reopen'); if (saved) { setOrderId(saved.id); setTab('worker'); } } }}><RotateCcw size={13} className="inline mr-1"/>Öppna igen</button>}</>}
      </div>
      {o.status === 'done' && <div className="text-xs text-slate-500">WooCommerce: {o.wc_sync_status || 'okänd'} {o.wc_sync_error && `(${o.wc_sync_error})`}</div>}
    </div>;
  };
  const itemCard = (o, item, done) => <div key={item.line_uid} className={`rounded-xl border p-3 space-y-2 ${done ? 'border-emerald-200 bg-emerald-50' : 'border-slate-200 bg-white'}`}>
    <div className="flex items-start justify-between gap-2"><div><div className="text-xs text-slate-500 font-mono">{item.sku} · {item.quantity_to_pack}x</div><div className="font-bold text-sm">{item.product_name}</div>{item.actual_weight_kg != null && <div className="text-xs text-indigo-700">{item.actual_weight_kg} kg</div>}</div>
      <div className="flex gap-1 shrink-0">{!done && <button disabled={busy} title="Väg artikel" className={button} onClick={() => openWeight(o, item)}>{item.quantity_to_pack > 1 ? <Split size={17}/> : <Scale size={17}/>}</button>}<button disabled={busy} className={done ? button : primary} onClick={() => toggle(o, item, !done)}>{done ? <ArrowLeft size={17}/> : <Check size={17}/>}</button></div></div>
    {!done && weightKey === item.line_uid && <div className="flex gap-2 items-center"><label className="text-xs font-bold" htmlFor="weight">Vikt kg</label><input id="weight" autoFocus inputMode="decimal" value={weightText} onChange={e => setWeightText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') saveWeight(o, item); }} className="w-28 border rounded-lg px-2 py-1 text-sm"/><button disabled={busy} className={primary} onClick={() => saveWeight(o, item)}>Spara</button><button className={button} onClick={() => setWeightKey(null)}>Avbryt</button></div>}
  </div>;
  return <div className="min-h-screen bg-slate-50 text-slate-900 font-sans">
    <header className="sticky top-0 z-30 bg-white border-b border-slate-200"><div className="max-w-7xl mx-auto p-3 sm:px-6 flex flex-wrap gap-3 justify-between items-center">
      <div><h1 className="font-black text-lg">Eldsberga Chark <span className="text-slate-400 text-xs">| Packstation</span></h1><div className={`text-xs ${syncError ? 'text-red-600' : 'text-emerald-700'}`}>{syncError || `Azure Cosmos Live · ${orders.length} ordrar · ${lastSync ? when(lastSync) : 'Ansluter...'}`}</div></div>
      <nav className="flex gap-1 bg-slate-100 rounded-xl p-1"><button className={tab === 'overview' ? primary : button} onClick={() => setTab('overview')}><Layers size={14} className="inline mr-1"/>Översikt</button><button className={tab === 'worker' ? primary : button} onClick={() => setTab('worker')}><Package size={14} className="inline mr-1"/>Packa</button>{admin && <button className={tab === 'admin' ? primary : button} onClick={() => setTab('admin')}><Settings size={14} className="inline mr-1"/>Admin</button>}</nav>
      <div className="flex items-center gap-2"><div className="relative" ref={menuRef}><button className={button} onClick={() => setPackerMenu(v => !v)}><User size={14} className="inline mr-1"/>{selected?.name || 'Välj packare'} <ChevronDown size={13} className="inline"/></button>{packerMenu && <div className="absolute right-0 top-full mt-1 bg-white border shadow-xl rounded-xl w-56 max-h-64 overflow-auto z-40">{packers.map(p => <button key={p.id} className="block w-full text-left px-4 py-2 hover:bg-slate-100 text-sm" onClick={() => choosePacker(p)}>{p.name} {p.pinEnabled && <Lock size={12} className="inline"/>}</button>)}{!packers.length && <p className="p-3 text-xs">Inga packare registrerade.</p>}</div>}</div>{admin && <button className={button} onClick={() => setImportOpen(true)}><Upload size={14} className="inline mr-1"/>Importera</button>}</div>
    </div></header>
    {toast && <div role="status" className={`fixed bottom-4 right-4 z-50 max-w-sm p-4 rounded-xl border shadow-xl bg-white text-sm font-bold ${toast.type === 'error' ? 'text-red-700' : 'text-slate-900'}`}>{toast.message}</div>}
    {!session && <div className="max-w-7xl mx-auto mt-4 px-4"><div className="rounded-lg border border-amber-300 bg-amber-50 text-amber-900 p-3 text-sm font-semibold">Välj en packare i menyn för att kunna ändra ordrar. PIN-kod verifieras av servern.</div></div>}
    {tab === 'overview' && <main className="max-w-7xl mx-auto p-4 sm:p-6"><div className="flex flex-wrap gap-2 mb-5 items-center">{[['all','Alla ordrar'],['to_pack','Att packa'],['packing','Packas nu'],['done','Klara']].map(([id,label]) => <button key={id} onClick={() => setFilter(id)} className={filter === id ? primary : button}>{label} ({counts[id]})</button>)}<div className="ml-auto flex items-center border bg-white rounded-lg px-2"><Search size={16}/><input className="p-2 text-sm outline-none w-48 sm:w-64" placeholder="Sök order, kund, SKU..." value={search} onChange={e => setSearch(e.target.value)}/>{search && <button onClick={() => setSearch('')}><X size={14}/></button>}</div></div>
      {loading ? <div className="p-12 text-center">Ansluter till Azure Cosmos DB...</div> : filter === 'all' ? <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">{['to_pack','packing','done'].map(status => <section key={status} className="bg-slate-100 rounded-2xl p-3"><h2 className="font-black uppercase text-sm mb-3">{STATUS[status]} ({visible.filter(o => o.status === status).length})</h2><div className="space-y-3">{visible.filter(o => o.status === status).map(card)}</div></section>)}</div> : <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">{visible.map(card)}</div>}
    </main>}
    {tab === 'worker' && <main className="max-w-7xl mx-auto p-4 sm:p-6">{!active ? <div className="max-w-3xl mx-auto bg-white rounded-xl border p-5"><h2 className="font-black text-xl mb-4">Välj nästa order att packa</h2><h3 className="text-indigo-800 font-bold mb-2">Pågående</h3><div className="space-y-2 mb-6">{orders.filter(o => o.status === 'packing').map(o => <button key={o.id} disabled={busy} className="w-full p-3 border rounded-lg text-left hover:bg-slate-50" onClick={() => claim(o, o.assigned_to_id !== selectedId)}>#{o.order_number} · {o.recipient_name} · {o.assigned_to}</button>)}</div><h3 className="font-bold mb-2">Väntar i kö ({counts.to_pack})</h3><div className="space-y-2">{orders.filter(o => o.status === 'to_pack').map(o => <button key={o.id} disabled={busy} className="w-full p-3 border rounded-lg text-left hover:bg-amber-50" onClick={() => claim(o)}>#{o.order_number} · {o.recipient_name} · {when(o.order_created_utc)}</button>)}</div></div> : <div className="space-y-5">
      <section className="bg-white border rounded-2xl p-5"><div className="flex flex-wrap justify-between gap-3"><div><button className={button} onClick={() => setOrderId(null)}><ArrowLeft size={14} className="inline"/> Byt order</button><h2 className="text-2xl font-black mt-3">Order #{active.order_number}</h2><p className="text-sm">{active.recipient_name} · Packas av: <b>{active.assigned_to || 'Ej tilldelad'}</b></p><p className="text-sm text-slate-600"><MapPin size={14} className="inline"/> {active.shipping_address_1}, {active.shipping_postcode} {active.shipping_city} ({active.shipping_country})</p>{active.recipient_phone && <p className="text-sm"><Phone size={14} className="inline"/> {active.recipient_phone}</p>}</div><div className="flex flex-wrap gap-2 items-start">{active.status === 'packing' && active.assigned_to_id === selectedId && <><button disabled={busy} className={button} onClick={async () => { if (await mutate(active, 'release')) { setOrderId(null); notice('Order släppt.'); } }}>Släpp order</button><button disabled={busy} className={primary} onClick={() => complete(active)}> <CheckCircle2 size={14} className="inline"/> Order klar</button></>}{active.status === 'done' && <button disabled={!active.label_url && !active.label_base64} className={primary} onClick={() => printLabel(active)}><Printer size={14} className="inline"/> Skriv ut fraktsedel</button>}</div></div>
      {active.customer_note && <div className="bg-amber-100 border-2 border-amber-400 rounded-xl p-3 mt-4 font-bold"><AlertCircle size={18} className="inline mr-2"/>Kundnotering: {active.customer_note}</div>}
      {active.status === 'packing' && active.assigned_to_id === selectedId && <div className="mt-4"><button className={button} onClick={() => { setAddress({ shipping_address_1: active.shipping_address_1 || '', shipping_postcode: active.shipping_postcode || '', shipping_city: active.shipping_city || '', shipping_country: active.shipping_country || 'SE' }); setEditingAddress(v => !v); }}>Ändra leveransadress</button>{editingAddress && <div className="flex flex-wrap gap-2 mt-2">{[['shipping_address_1','Gatuadress'],['shipping_postcode','Postnr'],['shipping_city','Ort'],['shipping_country','Land']].map(([key,label]) => <label key={key} className="text-xs">{label}<input className="block border rounded p-2 text-sm" value={address[key] || ''} onChange={e => setAddress(d => ({ ...d, [key]: e.target.value }))}/></label>)}<button disabled={busy} className={primary} onClick={() => saveAddress(active)}>Spara adress</button><button className={button} onClick={() => setEditingAddress(false)}>Avbryt</button></div>}</div>}
      <div className="mt-4 text-sm font-bold">Plockstatus: {active.items.filter(it => it.picked).length} av {active.items.length} rader klara</div><div className="bg-slate-100 h-2 rounded-full mt-2"><div className="bg-emerald-500 h-2 rounded-full" style={{ width: `${active.items.length ? active.items.filter(it => it.picked).length / active.items.length * 100 : 0}%` }}/></div>
      </section>
      {earlyComplete && <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3"><p className="text-sm font-bold">Alla återstående rader markeras som plockade. Fortsätta?</p><div className="flex gap-2"><button className={button} onClick={() => setEarlyComplete(false)}>Avbryt</button><button disabled={busy} className={primary} onClick={() => complete(active, true)}>Ja, klarmarkera alla</button></div></div>}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5"><section className="bg-white rounded-xl border p-4"><h3 className="font-black mb-3"><ClipboardList size={18} className="inline mr-2"/>Att plocka</h3><div className="space-y-2">{active.items.filter(it => !it.picked).map(it => itemCard(active, it, false))}{!active.items.some(it => !it.picked) && <p className="text-emerald-700 text-sm font-bold">Alla artiklar är plockade!</p>}</div></section><section className="bg-white rounded-xl border border-emerald-200 p-4"><h3 className="font-black mb-3"><ShieldCheck size={18} className="inline mr-2"/>Plockade</h3><div className="space-y-2">{active.items.filter(it => it.picked).map(it => itemCard(active, it, true))}</div></section></div>
    </div>}</main>}
    {tab === 'admin' && admin && <main className="max-w-3xl mx-auto p-4 sm:p-6 space-y-5"><section className="bg-white rounded-xl border p-5"><h2 className="font-black text-lg mb-3">Administrera packare</h2><form onSubmit={addPacker} className="flex flex-wrap items-end gap-3"><label className="text-xs font-bold">Namn<input className="block border rounded-lg p-2 text-sm" value={newName} onChange={e => setNewName(e.target.value)} placeholder="Packare"/></label><label className="text-xs font-bold"><input type="checkbox" checked={newPinEnabled} onChange={e => setNewPinEnabled(e.target.checked)}/> Kräv PIN</label><label className="text-xs font-bold">PIN<input className="block border rounded-lg p-2 text-sm" type="password" inputMode="numeric" maxLength={4} disabled={!newPinEnabled} value={newPin} onChange={e => setNewPin(e.target.value.replace(/\D/g, '').slice(0,4))}/></label><button disabled={busy} className={primary}><Plus size={14} className="inline"/> Lägg till</button></form></section><section className="bg-white rounded-xl border p-5"><h3 className="font-black mb-3">Registrerade packare ({packers.length})</h3><div className="divide-y">{packers.map(p => <div key={p.id} className="flex flex-wrap gap-2 items-center justify-between py-3"><div><b>{p.name}</b><p className="text-xs text-slate-500">{p.pinEnabled ? 'PIN aktiverad' : 'Ingen PIN'}</p></div><div className="flex flex-wrap gap-2">{editingPinId === p.id ? <><input autoFocus className="border rounded-lg p-2 w-24 text-sm" type="password" inputMode="numeric" maxLength={4} value={editingPin} onChange={e => setEditingPin(e.target.value.replace(/\D/g, '').slice(0,4))}/><button className={primary} disabled={busy} onClick={() => changePin(p.id, editingPin)}>Spara</button><button className={button} onClick={() => setEditingPinId(null)}>Avbryt</button></> : <><button className={button} onClick={() => { setEditingPinId(p.id); setEditingPin(''); }}><KeyRound size={14} className="inline"/> {p.pinEnabled ? 'Byt PIN' : 'Lägg till PIN'}</button>{p.pinEnabled && <button disabled={busy} className={button} onClick={() => changePin(p.id, null)}>Ta bort PIN</button>}<button disabled={busy || packers.length <= 1} className={button} onClick={async () => { if (window.confirm(`Ta bort ${p.name}?`)) await saveRoster(packers.filter(x => x.id !== p.id), 'Packare borttagen'); }}><Trash2 size={14}/></button></>}</div></div>)}</div></section></main>}
    {challenge && <div role="dialog" aria-modal="true" aria-label="Ange PIN-kod" className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"><form className="bg-white rounded-xl p-6 w-full max-w-sm space-y-4" onSubmit={e => { e.preventDefault(); selectPacker(challenge, pin); }}><h2 className="font-black text-lg">Ange PIN för {challenge.name}</h2><input autoFocus type="password" inputMode="numeric" maxLength={4} className="w-full border rounded-lg p-3 text-center text-xl tracking-widest" value={pin} onChange={e => { setPin(e.target.value.replace(/\D/g, '').slice(0,4)); setPinError(''); }}/>{pinError && <p className="text-red-700 text-xs" role="alert">{pinError}</p>}<div className="flex justify-end gap-2"><button type="button" className={button} onClick={() => setChallenge(null)}>Avbryt</button><button disabled={pin.length !== 4} className={primary}>Bekräfta</button></div></form></div>}
    {importOpen && admin && <div role="dialog" aria-modal="true" aria-label="Importera order" className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"><div className="bg-white rounded-xl p-6 w-full max-w-xl space-y-4"><h2 className="font-black text-lg">Importera warehouse.packing_queue</h2><p className="text-xs">Klistra in JSON-rader. Befintliga ordrar hoppas över och skrivs inte över.</p><textarea rows={9} className="w-full border rounded-lg p-3 text-xs font-mono" value={importText} onChange={e => setImportText(e.target.value)}/><div className="flex justify-end gap-2"><button className={button} onClick={() => setImportOpen(false)}>Avbryt</button><button disabled={busy} className={primary} onClick={importOrders}>Importera</button></div></div></div>}
  </div>;
}
