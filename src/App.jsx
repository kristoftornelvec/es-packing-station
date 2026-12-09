import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Package, ClipboardList, CheckCircle2, ArrowLeft, ArrowRight, User, Search, Upload,
  AlertCircle, Clock, MapPin, Phone, Check, Play, RotateCcw, Sparkles, X, Layers,
  ShieldCheck, ChevronDown, Lock, Unlock, Plus, Trash2, Settings, KeyRound, Scale,
  Split, Printer,
} from 'lucide-react';

// Original Eldsberga Chark visual design, with the newer secure API contract retained.
const PACKER_KEY = 'es_packing_selected_packer_id';
const SESSION_KEY = 'es_packing_session';
const STATUS = { to_pack: 'Att packa', packing: 'Packas nu', done: 'Klar' };
const fmtTime = value => {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleTimeString('sv-SE', { timeZone: 'Europe/Stockholm', hour: '2-digit', minute: '2-digit' });
};
const fmtDate = value => {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm', month: 'short', day: 'numeric' });
};
const normalize = doc => ({
  ...doc,
  id: String(doc.id ?? doc.order_id),
  items: (Array.isArray(doc.items) ? doc.items : []).filter(Boolean).map((it, i) => ({
    ...it, line_uid: it.line_uid || it.id || `${doc.id ?? doc.order_id}_${i}`, picked: !!(it.picked ?? it.done),
  })),
});
const parseWeight = value => {
  const str = String(value).trim().replace(',', '.');
  if (!/^\d+(\.\d{1,3})?$/.test(str)) return null;
  const n = Number(str);
  return Number.isFinite(n) && n > 0 && n <= 10000 ? n : null;
};
async function api(path, options = {}) {
  const response = await fetch(path, {
    cache: 'no-store', ...options,
    headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) },
  });
  if (response.status === 401) {
    window.location.assign('/.auth/login/aad?post_login_redirect_uri=/');
    throw new Error('Inloggning krävs');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.message || data.error || `HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return data;
}
function printLabel(order) {
  if (!order?.label_url && !order?.label_base64) return false;
  let url = order.label_url;
  let isObjectUrl = false;
  if (!url) {
    try {
      const bytes = Uint8Array.from(atob(order.label_base64), char => char.charCodeAt(0));
      url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      isObjectUrl = true;
    } catch (err) { console.error('PDF decode failed', err); return false; }
  }
  const old = document.getElementById('dhl-label-print-frame');
  if (old) old.remove();
  const frame = document.createElement('iframe');
  frame.id = 'dhl-label-print-frame';
  frame.title = 'Fraktsedel';
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
  frame.onload = () => {
    try { frame.contentWindow?.focus(); frame.contentWindow?.print(); }
    catch { window.open(url, '_blank', 'noopener,noreferrer'); }
  };
  frame.src = url;
  document.body.appendChild(frame);
  setTimeout(() => { frame.remove(); if (isObjectUrl) URL.revokeObjectURL(url); }, 120000);
  return true; // A print request is not confirmation that a printer produced a label.
}
function groupImport(rows) {
  const grouped = new Map();
  for (const row of rows) {
    const id = String(row?.order_id ?? row?.id ?? '');
    if (!id) continue;
    if (!grouped.has(id)) grouped.set(id, {
      id, order_id: row.order_id ?? id, order_number: String(row.order_number || id),
      order_created_utc: row.order_created_utc || new Date().toISOString(),
      recipient_name: row.recipient_name || '', shipping_address_1: row.shipping_address_1 || '',
      shipping_postcode: row.shipping_postcode || '', shipping_city: row.shipping_city || '',
      shipping_country: row.shipping_country || 'SE', recipient_phone: row.recipient_phone || '',
      customer_note: row.customer_note || row.customer_message || '', items: [],
    });
    const order = grouped.get(id);
    const items = Array.isArray(row.items) ? row.items : (row.product_name || row.sku ? [row] : []);
    for (const item of items) order.items.push({
      line_uid: item.line_uid || `${id}_${order.items.length}`,
      sku: item.sku || '-', product_name: item.product_name || 'Okänd produkt',
      quantity_to_pack: Number(item.quantity_to_pack), requires_weight: !!item.requires_weight,
    });
  }
  return [...grouped.values()];
}
const baseButton = 'inline-flex items-center justify-center gap-1.5 rounded-lg font-bold transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed';
const subtleButton = `${baseButton} px-3 py-2 text-xs bg-white border border-slate-200 text-slate-700 hover:bg-slate-50`;
const darkButton = `${baseButton} px-4 py-2.5 text-xs bg-slate-900 hover:bg-slate-800 text-white shadow-xs`;
const greenButton = `${baseButton} px-4 py-2.5 text-xs bg-emerald-600 hover:bg-emerald-700 text-white`;
const inputClass = 'px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 focus:outline-none focus:border-indigo-500';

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
  const [confirmation, setConfirmation] = useState(null);
  const busyRef = useRef(false);
  const fetchRef = useRef(false);
  const menuRef = useRef(null);
  const pinRef = useRef(null);

  const notice = useCallback((message, type = 'success') => setToast({ message, type, id: Date.now() }), []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    const close = event => { if (!menuRef.current?.contains(event.target)) setPackerMenu(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  useEffect(() => { setWeightKey(null); setEditingAddress(false); setEarlyComplete(false); }, [orderId]);
  useEffect(() => { if (challenge) pinRef.current?.focus(); }, [challenge]);

  const refreshOrders = useCallback(async (initial = false) => {
    if (fetchRef.current || busyRef.current) { if (initial) setLoading(false); return; }
    fetchRef.current = true;
    try {
      const docs = await api('/api/orders');
      setOrders(Array.isArray(docs) ? docs.map(normalize) : []);
      setSyncError(''); setLastSync(new Date());
    } catch (err) { setSyncError(err.message); }
    finally { fetchRef.current = false; if (initial) setLoading(false); }
  }, []);
  const refreshPackers = useCallback(async () => {
    try {
      const data = await api('/api/packers');
      setPackers(data.packers || []);
      setRosterEtag(data._etag || null);
    } catch (err) { setSyncError(err.message); }
  }, []);
  useEffect(() => {
    fetch('/.auth/me', { cache: 'no-store' }).then(res => res.ok ? res.json() : null)
      .then(data => setAdmin(!!data?.clientPrincipal?.userRoles?.includes('packadmin')))
      .catch(() => setAdmin(false));
    refreshOrders(true); refreshPackers();
    const ordersTimer = setInterval(() => { if (document.visibilityState === 'visible') refreshOrders(); }, 10000);
    const packersTimer = setInterval(() => { if (document.visibilityState === 'visible') refreshPackers(); }, 60000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') { refreshOrders(); refreshPackers(); }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(ordersTimer); clearInterval(packersTimer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refreshOrders, refreshPackers]);

  const selected = packers.find(p => p.id === selectedId);
  const active = orders.find(o => o.id === orderId);
  const counts = useMemo(() => ({
    all: orders.length,
    to_pack: orders.filter(o => o.status === 'to_pack').length,
    packing: orders.filter(o => o.status === 'packing').length,
    done: orders.filter(o => o.status === 'done').length,
  }), [orders]);
  const visible = useMemo(() => orders.filter(o => {
    if (filter !== 'all' && o.status !== filter) return false;
    const query = search.toLowerCase().trim();
    return !query || [o.order_number, o.recipient_name, o.shipping_city, o.assigned_to,
      ...(o.items || []).flatMap(it => [it.sku, it.product_name])]
      .some(value => String(value || '').toLowerCase().includes(query));
  }), [orders, filter, search]);
  const sortedQueue = useMemo(() => orders.filter(o => o.status === 'to_pack')
    .sort((a, b) => (Date.parse(a.order_created_utc) || 0) - (Date.parse(b.order_created_utc) || 0)), [orders]);

  const selectPacker = async (packer, enteredPin = '') => {
    try {
      const result = await api('/api/packers/select', {
        method: 'POST', body: JSON.stringify({ packerId: packer.id, pin: enteredPin }),
      });
      setSelectedId(result.packer.id); setSession(result.session);
      localStorage.setItem(PACKER_KEY, result.packer.id);
      sessionStorage.setItem(SESSION_KEY, result.session);
      setChallenge(null); setPin(''); setPinError(''); setPackerMenu(false);
      notice(`Aktiv packare: ${result.packer.name}`, 'info');
    } catch (err) {
      if (packer.pinEnabled) setPinError(err.message === 'INVALID_PIN' ? 'Fel PIN-kod.' : err.message);
      else notice(err.message, 'error');
    }
  };
  const choosePacker = packer => {
    setPackerMenu(false);
    if (packer.pinEnabled) { setChallenge(packer); setPin(''); setPinError(''); }
    else selectPacker(packer);
  };
  const mutate = async (order, action, changes = {}) => {
    if (busyRef.current) return null;
    if (!session || !selected) { notice('Välj och verifiera aktiv packare först.', 'error'); return null; }
    busyRef.current = true; setBusy(true);
    try {
      const saved = normalize(await api('/api/orders', {
        method: 'POST', headers: { 'x-packer-session': session },
        body: JSON.stringify({ id: order.id, _etag: order._etag, action, ...changes }),
      }));
      setOrders(prev => prev.map(o => o.id === saved.id ? saved : o));
      setSyncError('');
      return saved;
    } catch (err) {
      notice(err.status === 409 ? 'Konflikt: ordern har ändrats av en annan packare. Uppdaterar...' : err.message, 'error');
      if (err.status === 403 && err.message === 'PACKER_SESSION_REQUIRED') {
        setSession(''); sessionStorage.removeItem(SESSION_KEY);
      }
      return null;
    } finally {
      busyRef.current = false; setBusy(false);
      setTimeout(() => refreshOrders(), 0);
    }
  };
  const claim = async (order, takeover = false) => {
    if (order.status === 'done') { setOrderId(order.id); setTab('worker'); return; }
    if (takeover) {
      setConfirmation({
        title: 'Ta över pågående order?',
        message: `Order #${order.order_number} packas av ${order.assigned_to || 'en annan packare'}. Vill du ta över ordern?`,
        confirmText: 'Ja, ta över', tone: 'indigo',
        onConfirm: async () => {
          const saved = await mutate(order, 'takeover');
          if (saved) { setOrderId(saved.id); setTab('worker'); }
        },
      });
      return;
    }
    const saved = await mutate(order, 'claim');
    if (saved) { setOrderId(saved.id); setTab('worker'); }
  };
  const toggle = async (order, item, picked) => {
    if (picked && item.requires_weight && parseWeight(item.actual_weight_kg ?? '') === null) {
      setWeightKey(item.line_uid); setWeightText('');
      notice('Fyll i vikten (kg) innan du bockar av raden.', 'error');
      return;
    }
    await mutate(order, 'update', { items: order.items.map(it => it.line_uid === item.line_uid ? { ...it, picked } : it) });
  };
  const openWeight = async (order, item) => {
    if (item.quantity_to_pack > 1) {
      const id = crypto.randomUUID();
      const items = order.items.flatMap(it => it.line_uid === item.line_uid ? [
        { ...it, quantity_to_pack: it.quantity_to_pack - 1 },
        { ...it, line_uid: id, parent_line_uid: item.line_uid, quantity_to_pack: 1,
          picked: false, requires_weight: true, actual_weight_kg: null },
      ] : [it]);
      const saved = await mutate(order, 'update', { items });
      if (saved) { setWeightKey(id); setWeightText(''); notice(`Delade ut 1x ${item.product_name} för vägning`, 'info'); }
    } else {
      setWeightKey(item.line_uid);
      setWeightText(item.actual_weight_kg == null ? '' : String(item.actual_weight_kg));
    }
  };
  const saveWeight = async (order, item) => {
    const weight = parseWeight(weightText);
    if (weight === null) { notice('Ange giltig vikt i kg, högst tre decimaler.', 'error'); return; }
    const saved = await mutate(order, 'update', {
      items: order.items.map(it => it.line_uid === item.line_uid
        ? { ...it, actual_weight_kg: weight, requires_weight: true } : it),
    });
    if (saved) { setWeightKey(null); notice(`Vikt sparad: ${weight} kg`); }
  };
  const complete = async (order, force = false) => {
    if ((order.items || []).some(it => it.requires_weight && parseWeight(it.actual_weight_kg ?? '') === null)) {
      notice('En eller flera artiklar saknar obligatorisk vikt.', 'error'); return;
    }
    const items = force ? order.items.map(it => ({ ...it, picked: true })) : order.items;
    if (items.some(it => !it.picked)) { setEarlyComplete(true); return; }
    const saved = await mutate(order, 'complete', { items });
    if (saved) {
      setEarlyComplete(false); setOrderId(null); setTab('overview');
      notice(`Order #${order.order_number} klar! WooCommerce-synk köad.`, 'success');
    }
  };
  const saveAddress = async order => {
    const saved = await mutate(order, 'update', { address });
    if (saved) { setEditingAddress(false); notice('Leveransadress uppdaterad'); }
  };
  const saveRoster = async (list, message) => {
    if (busyRef.current) return false;
    busyRef.current = true; setBusy(true);
    try {
      const data = await api('/api/packers', {
        method: 'POST', body: JSON.stringify({ packers: list, _etag: rosterEtag }),
      });
      setPackers(data.packers); setRosterEtag(data._etag); notice(message); return true;
    } catch (err) {
      notice(err.status === 409 ? 'Packarlistan har ändrats. Laddar om.' : err.message, 'error');
      await refreshPackers(); return false;
    } finally { busyRef.current = false; setBusy(false); }
  };
  const addPacker = async event => {
    event.preventDefault();
    const name = newName.trim();
    if (!name || packers.some(p => p.name.toLowerCase() === name.toLowerCase())) {
      notice('Ange ett unikt namn för packaren.', 'error'); return;
    }
    if (newPinEnabled && !/^\d{4}$/.test(newPin)) {
      notice('PIN-koden måste vara exakt fyra siffror.', 'error'); return;
    }
    const packer = { id: `packer_${crypto.randomUUID().replaceAll('-', '')}`, name,
      ...(newPinEnabled ? { newPin } : {}) };
    if (await saveRoster([...packers, packer], `Lade till packare: ${name}`)) {
      setNewName(''); setNewPin(''); setNewPinEnabled(false);
    }
  };
  const changePin = async (id, newValue) => {
    if (newValue !== null && !/^\d{4}$/.test(newValue)) {
      notice('PIN-koden måste vara exakt fyra siffror.', 'error'); return;
    }
    if (await saveRoster(packers.map(p => p.id === id ? { ...p, newPin: newValue } : p), 'PIN-kod uppdaterad')) {
      setEditingPinId(null); setEditingPin('');
    }
  };
  const importOrders = async () => {
    if (busy) return;
    try {
      const parsed = JSON.parse(importText);
      const grouped = groupImport(Array.isArray(parsed) ? parsed : [parsed]);
      if (!grouped.length) throw new Error('Inga giltiga orderrader.');
      setBusy(true);
      const result = await api('/api/orders/import', { method: 'POST', body: JSON.stringify(grouped) });
      notice(`Importerade ${result.created}, hoppade över ${result.skipped}, fel ${result.errors.length}.`,
        result.errors.length ? 'error' : 'success');
      setImportOpen(false); setImportText('');
    } catch (err) { notice(`Importfel: ${err.message}`, 'error'); }
    finally { setBusy(false); refreshOrders(); }
  };
  const confirmAction = async () => {
    const action = confirmation?.onConfirm;
    setConfirmation(null);
    if (action) await action();
  };

  const renderOrderCard = order => {
    const total = (order.items || []).reduce((sum, it) => sum + (Number(it.quantity_to_pack) || 0), 0);
    const done = (order.items || []).filter(it => it.picked).reduce((sum, it) => sum + (Number(it.quantity_to_pack) || 0), 0);
    const other = order.status === 'packing' && order.assigned_to_id !== selectedId;
    return (
      <div key={order.id} className={`bg-white rounded-xl border transition-colors p-4 flex flex-col justify-between gap-3 shadow-xs ${
        order.status === 'packing' ? 'border-indigo-300 ring-1 ring-indigo-100' :
        order.status === 'done' ? 'border-emerald-200 bg-emerald-50/20' : 'border-slate-200 hover:border-slate-300'
      }`}>
        <div>
          <div className="flex items-center justify-between gap-2 mb-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-lg font-extrabold tracking-tight text-slate-900">#{String(order.order_number || order.id).replace(/^#/, '')}</span>
              <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 bg-slate-100 px-2 py-0.5 rounded-md"><Clock className="w-3 h-3" />{fmtTime(order.order_created_utc)}</span>
            </div>
            {order.status === 'to_pack' && <span className="shrink-0 px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800 border border-amber-200">Att packa</span>}
            {order.status === 'packing' && <span className="inline-flex items-center gap-1 shrink-0 px-2.5 py-0.5 rounded-full text-xs font-bold bg-indigo-100 text-indigo-800 border border-indigo-200"><span className="w-1.5 h-1.5 rounded-full bg-indigo-600 animate-pulse" />{order.assigned_to || 'Pågår'}</span>}
            {order.status === 'done' && <span className="inline-flex items-center gap-1 shrink-0 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-200"><Check className="w-3 h-3" />Klar</span>}
          </div>
          <div className="text-sm font-semibold text-slate-800">{order.recipient_name}</div>
          <div className="text-xs text-slate-500 flex items-center gap-1 mt-0.5"><MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />{order.shipping_postcode} {order.shipping_city} ({order.shipping_country})</div>
          {order.customer_note && <div className="mt-2.5 p-2 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-1.5"><AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" /><span className="font-bold leading-snug">{order.customer_note}</span></div>}
          <div className="mt-3 pt-2.5 border-t border-slate-100 space-y-1">
            {(order.items || []).slice(0, 3).map(item => <div key={item.line_uid} className="flex items-center justify-between text-xs gap-2">
              <span className={`truncate ${item.picked ? 'line-through text-slate-400' : 'text-slate-700 font-medium'}`}>{item.product_name}{item.actual_weight_kg != null ? ` (${item.actual_weight_kg} kg)` : ''}</span>
              <span className={`shrink-0 font-bold px-1.5 py-0.5 rounded ${item.picked ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-800'}`}>{item.quantity_to_pack}x</span>
            </div>)}
            {(order.items || []).length > 3 && <div className="text-xs text-slate-400 font-medium">+ {order.items.length - 3} fler orderrader...</div>}
          </div>
        </div>
        <div className="pt-2 flex items-center justify-between gap-2">
          <span className={`text-xs font-semibold ${order.status === 'packing' ? 'text-indigo-700' : 'text-slate-500'}`}>
            {order.status === 'packing' ? `Plockat: ${done} / ${total} st` : `${order.items.length} rader (${total} st)`}
          </span>
          {order.status === 'to_pack' && <button disabled={busy} onClick={() => claim(order)} className={darkButton}><Play className="w-3.5 h-3.5 fill-current" />Plocka order</button>}
          {order.status === 'packing' && <button disabled={busy} onClick={() => claim(order, other)} className={`${baseButton} px-3.5 py-2 text-xs shadow-xs ${other ? 'bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-300' : 'bg-indigo-600 hover:bg-indigo-700 text-white'}`}>{other ? 'Ta över / Öppna' : 'Fortsätt packa'}<ArrowRight className="w-3.5 h-3.5" /></button>}
          {order.status === 'done' && <div className="flex items-center gap-1.5">
            {(order.label_url || order.label_base64) && <button onClick={() => { if (!printLabel(order)) notice('Kunde inte öppna fraktsedeln.', 'error'); }} className={`${darkButton} px-2.5 py-1.5`}><Printer className="w-3.5 h-3.5" />Fraktsedel</button>}
            {admin && <button disabled={busy} onClick={() => setConfirmation({
              title: 'Öppna färdig order igen?', message: `Order #${order.order_number} öppnas för kontroll. WooCommerce ändras inte automatiskt.`,
              confirmText: 'Ja, öppna igen', tone: 'amber',
              onConfirm: async () => { const saved = await mutate(order, 'reopen'); if (saved) { setOrderId(saved.id); setTab('worker'); } },
            })} className={`${subtleButton} px-2.5 py-1.5`}><RotateCcw className="w-3.5 h-3.5" />Öppna igen</button>}
          </div>}
        </div>
        {order.status === 'done' && <div className="text-[11px] text-slate-500">WooCommerce: {order.wc_sync_status || 'okänd'}{order.wc_sync_error ? ` (${order.wc_sync_error})` : ''}</div>}
      </div>
    );
  };

  const renderItem = (order, item, picked) => {
    const editing = weightKey === item.line_uid;
    const hasWeight = item.actual_weight_kg !== null && item.actual_weight_kg !== undefined;
    const multi = Number(item.quantity_to_pack) > 1;
    const canEdit = order.status === 'packing' && order.assigned_to_id === selectedId;
    return (
      <div key={item.line_uid} className={`rounded-xl border-2 transition-colors ${picked ? 'border-emerald-200 bg-emerald-50/50 hover:bg-amber-50/70 hover:border-amber-300' : item.requires_weight && !hasWeight ? 'border-amber-400 bg-amber-50/30' : 'border-slate-200 bg-white hover:border-emerald-400'}`}>
        <div className="p-3.5 sm:p-4 flex items-center justify-between gap-3">
          <button type="button" disabled={busy || !canEdit} onClick={() => toggle(order, item, !picked)} className="flex-1 text-left flex items-center gap-3.5 min-w-0 group cursor-pointer disabled:opacity-50">
            <div className={`w-14 h-14 rounded-xl text-white flex flex-col items-center justify-center shrink-0 transition-colors ${picked ? 'bg-emerald-600 group-hover:bg-amber-500' : 'bg-slate-900 group-hover:bg-emerald-600'}`}>
              <span className="text-xl font-black leading-none">{item.quantity_to_pack}x</span>
              <span className="text-[10px] font-bold uppercase opacity-75 mt-0.5">antal</span>
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-mono font-bold text-slate-500">Art.nr: {item.sku}</span>
                {hasWeight && <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-100 text-indigo-900 text-xs font-extrabold"><Scale className="w-3 h-3" />{item.actual_weight_kg} kg</span>}
              </div>
              <div className={`text-base font-extrabold leading-snug mt-0.5 ${picked ? 'text-slate-700' : 'text-slate-900'}`}>{item.product_name}</div>
            </div>
          </button>
          <div className="shrink-0 flex items-center gap-2">
            {!picked && <button type="button" disabled={busy || !canEdit} onClick={() => openWeight(order, item)} title={multi ? 'Dela ut 1 st för individuell vägning' : 'Ange eller ändra vikt'} className={`inline-flex items-center gap-1 px-2.5 py-2 rounded-lg border text-xs font-bold transition-colors cursor-pointer disabled:opacity-40 ${hasWeight ? 'border-indigo-200 bg-indigo-50 text-indigo-800 hover:bg-indigo-100' : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-amber-50 hover:border-amber-300'}`}>
              {multi ? <Split className="w-3.5 h-3.5" /> : <Scale className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{multi ? 'Väg 1 st' : hasWeight ? 'Ändra vikt' : 'Ange vikt'}</span>
            </button>}
            <button type="button" disabled={busy || !canEdit} onClick={() => toggle(order, item, !picked)} title={picked ? 'Flytta tillbaka till Att plocka' : 'Markera som plockad'} className={`w-10 h-10 rounded-xl border flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40 ${picked ? 'bg-white border-slate-200 text-slate-600 hover:bg-amber-500 hover:text-white' : 'border-slate-200 text-slate-500 hover:border-emerald-500 hover:bg-emerald-600 hover:text-white'}`}>
              {picked ? <ArrowLeft className="w-5 h-5" /> : <Check className="w-5 h-5" />}
            </button>
          </div>
        </div>
        {!picked && editing && <div className="px-4 pb-3.5 pt-2 border-t border-amber-200/80 bg-amber-50/70 rounded-b-xl flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2"><Scale className="w-4 h-4 text-amber-700" /><label htmlFor={`weight-${item.line_uid}`} className="text-xs font-extrabold text-amber-950">Vikt (kg):</label>
            <input id={`weight-${item.line_uid}`} type="text" inputMode="decimal" autoFocus value={weightText} onChange={e => setWeightText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); saveWeight(order, item); } else if (e.key === 'Escape') setWeightKey(null); }} placeholder="t.ex. 1,25" className="w-28 px-2.5 py-1.5 rounded-lg border-2 border-amber-400 bg-white font-mono text-sm font-extrabold text-slate-900 focus:border-indigo-600 outline-none" />
            <span className="text-xs font-bold text-slate-500">kg</span>
          </div>
          <div className="flex items-center gap-1.5"><button disabled={busy || !canEdit} onClick={() => saveWeight(order, item)} className={greenButton}>Spara vikt</button><button onClick={() => setWeightKey(null)} className={subtleButton}>Stäng</button></div>
        </div>}
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col font-sans antialiased">
      {/* Original sticky header */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 min-h-16 py-2 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-slate-900 text-white flex items-center justify-center font-black text-sm tracking-tight shadow-xs">EC</div>
            <div>
              <div className="flex items-center gap-2"><h1 className="text-base sm:text-lg font-extrabold tracking-tight text-slate-900 leading-none">Eldsberga Chark</h1><span className="hidden sm:inline-block text-xs font-semibold text-slate-400">| Packstation</span></div>
              <div className="flex items-center gap-1.5 mt-1">
                {syncError ? <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-600"><span className="w-2 h-2 rounded-full bg-red-500" />{syncError}</span>
                  : <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700"><span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />Azure Cosmos Live ({orders.length} ordrar){lastSync && <span className="text-slate-400 font-normal hidden md:inline">• {fmtTime(lastSync)}</span>}</span>}
              </div>
            </div>
          </div>
          <nav className="flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200" aria-label="Huvudnavigering">
            <button onClick={() => setTab('overview')} className={`flex items-center gap-2 px-3 sm:px-4 py-2 rounded-lg text-sm font-bold transition-colors cursor-pointer ${tab === 'overview' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'}`}><Layers className="w-4 h-4" />Översikt<span className="ml-0.5 px-1.5 py-0.5 text-xs rounded-md bg-slate-200/80 text-slate-800 font-extrabold">{counts.to_pack + counts.packing}</span></button>
            <button onClick={() => setTab('worker')} className={`flex items-center gap-2 px-3 sm:px-4 py-2 rounded-lg text-sm font-bold transition-colors cursor-pointer ${tab === 'worker' ? 'bg-slate-900 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'}`}><Package className="w-4 h-4" />Packa{active && <span className="px-1.5 py-0.5 text-xs rounded-md bg-indigo-500 text-white font-extrabold">#{active.order_number}</span>}</button>
            {admin && <button onClick={() => setTab('admin')} className={`flex items-center gap-2 px-3 sm:px-4 py-2 rounded-lg text-sm font-bold transition-colors cursor-pointer ${tab === 'admin' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'}`}><Settings className="w-4 h-4" />Admin</button>}
          </nav>
          <div className="flex items-center gap-2">
            <div className="relative" ref={menuRef}>
              <button type="button" onClick={() => setPackerMenu(prev => !prev)} aria-expanded={packerMenu} className="flex items-center gap-2 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg px-3 py-1.5 text-xs font-bold text-slate-800 cursor-pointer transition-colors"><User className="w-4 h-4 text-indigo-600 shrink-0" /><span className="truncate max-w-[100px] sm:max-w-[130px]">{selected?.name || 'Välj packare'}</span>{selected?.pinEnabled && <Lock className="w-3 h-3 text-slate-400" />}<ChevronDown className="w-3.5 h-3.5 text-slate-500" /></button>
              {packerMenu && <div className="absolute right-0 mt-2 w-64 bg-white rounded-xl border border-slate-200 shadow-xl py-1.5 z-50"><div className="px-3 py-1.5 text-[11px] font-extrabold uppercase tracking-wider text-slate-400 border-b border-slate-100">Välj aktiv packare</div><div className="max-h-64 overflow-y-auto py-1">
                {packers.map(packer => <button key={packer.id} type="button" onClick={() => choosePacker(packer)} className={`w-full px-3.5 py-2.5 text-left text-sm flex items-center justify-between gap-2 transition-colors cursor-pointer ${packer.id === selectedId ? 'bg-indigo-50 text-indigo-900 font-extrabold' : 'text-slate-700 hover:bg-slate-50 font-semibold'}`}><span className="flex items-center gap-2 min-w-0"><User className="w-4 h-4 shrink-0 text-indigo-600" /><span className="truncate">{packer.name}</span></span><span className="flex items-center gap-1.5">{packer.pinEnabled && <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold"><Lock className="w-2.5 h-2.5" />PIN</span>}{packer.id === selectedId && <Check className="w-4 h-4 text-indigo-600" />}</span></button>)}
                {!packers.length && <p className="p-3 text-xs text-slate-500">Inga packare registrerade.</p>}
              </div>{admin && <div className="border-t border-slate-100 pt-1 px-2"><button onClick={() => { setPackerMenu(false); setTab('admin'); }} className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold text-slate-600 hover:bg-slate-100 flex items-center gap-1.5"><Settings className="w-3.5 h-3.5" />Hantera packare i Admin...</button></div>}</div>}
            </div>
            {admin && <button onClick={() => setImportOpen(true)} className="hidden md:inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"><Upload className="w-3.5 h-3.5" />Importera kö</button>}
          </div>
        </div>
      </header>

      {/* Original custom in-app toast. No native browser alerts. */}
      {toast && <div role="status" aria-live="polite" className={`fixed bottom-5 right-5 left-5 sm:left-auto z-50 flex items-center gap-2.5 px-4 py-3 rounded-xl shadow-lg border bg-white text-sm font-bold text-slate-900 ${toast.type === 'error' ? 'border-red-200' : toast.type === 'info' ? 'border-indigo-200' : 'border-emerald-200'}`}>
        {toast.type === 'success' && <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />}
        {toast.type === 'info' && <Sparkles className="w-5 h-5 text-indigo-600 shrink-0" />}
        {toast.type === 'error' && <AlertCircle className="w-5 h-5 text-red-600 shrink-0" />}
        <span>{toast.message}</span><button type="button" onClick={() => setToast(null)} aria-label="Stäng meddelande" className="ml-2 text-slate-400 hover:text-slate-700"><X className="w-4 h-4" /></button>
      </div>}
      {!session && <div className="max-w-7xl w-full mx-auto mt-4 px-4 sm:px-6"><div className="rounded-xl border border-amber-300 bg-amber-50 text-amber-900 p-3 text-sm font-semibold flex gap-2 items-center"><AlertCircle className="w-5 h-5 shrink-0" />Välj en packare uppe till höger för att kunna ändra ordrar.</div></div>}

      {/* Original three-column overview */}
      {tab === 'overview' && <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-6">
          <div className="flex flex-wrap items-center gap-2">
            {[
              ['all', 'Alla ordrar', 'bg-slate-900 text-white border-slate-900', 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'],
              ['to_pack', 'Att packa', 'bg-amber-500 text-white border-amber-500', 'bg-white text-amber-800 border-amber-200 hover:bg-amber-50'],
              ['packing', 'Packas nu', 'bg-indigo-600 text-white border-indigo-600', 'bg-white text-indigo-800 border-indigo-200 hover:bg-indigo-50'],
              ['done', 'Klara', 'bg-emerald-600 text-white border-emerald-600', 'bg-white text-emerald-800 border-emerald-200 hover:bg-emerald-50'],
            ].map(([id, label, selectedClass, normalClass]) => <button key={id} onClick={() => setFilter(id)} className={`px-3.5 py-2 rounded-lg text-xs font-extrabold border transition-colors cursor-pointer inline-flex items-center gap-1.5 ${filter === id ? selectedClass : normalClass}`}>{id !== 'all' && <span className="w-2 h-2 rounded-full bg-current" />}{label} ({counts[id]})</button>)}
          </div>
          <div className="relative w-full lg:w-80"><Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" /><input type="text" value={search} onChange={e => setSearch(e.target.value)} placeholder="Sök ordernr, kund, SKU eller packare..." className="w-full pl-9 pr-8 py-2 bg-white border border-slate-200 rounded-lg text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-slate-400" />{search && <button onClick={() => setSearch('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"><X className="w-4 h-4" /></button>}</div>
        </div>
        {loading ? <div className="bg-white rounded-xl border border-slate-200 p-12 text-center text-slate-500 font-medium">Ansluter till Azure Cosmos DB...</div>
          : filter === 'all' ? <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-start">
            {[
              ['to_pack', 'Att packa', 'bg-slate-100/80 border-slate-200/80', 'bg-amber-500', 'bg-amber-100 text-amber-900', 'Inga ordrar väntar på att packas'],
              ['packing', 'Packas nu', 'bg-indigo-50/50 border-indigo-200/70', 'bg-indigo-600', 'bg-indigo-100 text-indigo-900', 'Ingen order packas just nu'],
              ['done', 'Klara / Packade', 'bg-emerald-50/40 border-emerald-200/70', 'bg-emerald-600', 'bg-emerald-100 text-emerald-900', 'Inga klarmarkerade ordrar ännu'],
            ].map(([status, label, columnClass, dotClass, badgeClass, empty]) => {
              const list = visible.filter(o => o.status === status);
              return <section key={status} className={`rounded-2xl p-3.5 border ${columnClass}`}><div className="flex items-center justify-between px-1 mb-3"><div className="flex items-center gap-2"><span className={`w-2.5 h-2.5 rounded-full ${dotClass}`} /><h2 className="text-sm font-extrabold uppercase tracking-wider text-slate-800">{label}</h2></div><span className={`px-2.5 py-0.5 rounded-full text-xs font-extrabold ${badgeClass}`}>{list.length}</span></div><div className="space-y-3">{list.map(renderOrderCard)}{list.length === 0 && <div className="bg-white/70 rounded-xl border border-dashed border-slate-300 p-8 text-center text-xs font-semibold text-slate-400">{empty}</div>}</div></section>;
            })}
          </div> : <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">{visible.map(renderOrderCard)}{!visible.length && <div className="col-span-full bg-white rounded-xl border border-slate-200 p-10 text-center text-sm font-semibold text-slate-400">Inga ordrar matchar ditt filter.</div>}</div>}
      </main>}

      {/* Original packing station layout */}
      {tab === 'worker' && <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6">
        {!active ? <div className="max-w-3xl mx-auto"><div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs">
          <div className="flex items-center justify-between mb-4 gap-3"><div><h2 className="text-lg font-extrabold text-slate-900">Välj nästa order att packa</h2><p className="text-sm text-slate-500">Sorterat med äldsta order först. Välj en order för <span className="font-bold text-slate-800">{selected?.name || 'aktiv packare'}</span>.</p></div><button onClick={() => setTab('overview')} className={subtleButton}>Till översikt</button></div>
          {counts.packing > 0 && <div className="mb-6"><div className="text-xs font-extrabold uppercase tracking-wider text-indigo-700 mb-2">Pågående packning</div><div className="space-y-2">{orders.filter(o => o.status === 'packing').map(order => <button key={order.id} disabled={busy} onClick={() => claim(order, order.assigned_to_id !== selectedId)} className="w-full text-left p-4 rounded-xl border border-indigo-200 bg-indigo-50/60 hover:bg-indigo-100/70 flex items-center justify-between gap-3 cursor-pointer disabled:opacity-40"><div><div className="flex items-center gap-2"><span className="font-extrabold text-slate-900">#{order.order_number}</span><span className="text-xs font-bold px-2 py-0.5 rounded bg-indigo-600 text-white">Packas av {order.assigned_to || 'Okänd'}</span></div><div className="text-xs text-slate-600 mt-0.5">{order.recipient_name} • {order.shipping_city} • {order.items.length} artiklar</div></div><span className="inline-flex items-center gap-1 text-xs font-extrabold text-indigo-700">Öppna <ArrowRight className="w-4 h-4" /></span></button>)}</div></div>}
          <div className="text-xs font-extrabold uppercase tracking-wider text-slate-500 mb-2">Väntar i kö ({counts.to_pack})</div><div className="space-y-2.5">{sortedQueue.map((order, index) => <button key={order.id} disabled={busy} onClick={() => claim(order)} className={`w-full text-left p-4 rounded-xl border transition-colors flex items-center justify-between gap-4 cursor-pointer disabled:opacity-40 ${index === 0 ? 'border-amber-300 bg-amber-50/40 hover:bg-amber-50' : 'border-slate-200 bg-white hover:bg-slate-50'}`}><div><div className="flex flex-wrap items-center gap-2"><span className="text-base font-extrabold text-slate-900">#{order.order_number}</span>{index === 0 && <span className="text-[11px] font-extrabold px-2 py-0.5 rounded bg-amber-500 text-white">NÄSTA I TUR</span>}<span className="text-xs text-slate-500">{fmtDate(order.order_created_utc)} {fmtTime(order.order_created_utc)}</span></div><div className="text-sm font-medium text-slate-700 mt-0.5">{order.recipient_name} • {order.shipping_postcode} {order.shipping_city}</div>{order.customer_note && <div className="text-xs font-bold text-amber-800 mt-1 flex items-center gap-1"><AlertCircle className="w-3.5 h-3.5 text-amber-600" />{order.customer_note}</div>}</div><div className="flex items-center gap-3 shrink-0"><span className="hidden sm:inline text-xs font-bold text-slate-600 bg-slate-100 px-2.5 py-1 rounded-lg">{order.items.reduce((sum, it) => sum + (Number(it.quantity_to_pack) || 0), 0)} st</span><span className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-extrabold"><Play className="w-3.5 h-3.5 fill-current" />Starta</span></div></button>)}{!counts.to_pack && <div className="p-8 text-center rounded-xl border border-dashed border-slate-200 text-sm font-semibold text-slate-500">Alla ordrar i kön är plockade!</div>}</div>
        </div></div> : <div className="space-y-5">
          <section className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs">
            <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4"><div className="space-y-2 flex-1 min-w-0"><div className="flex flex-wrap items-center gap-2.5"><button onClick={() => setOrderId(null)} className="inline-flex items-center gap-1 text-xs font-bold text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 px-2.5 py-1.5 rounded-lg"><ArrowLeft className="w-3.5 h-3.5" />Byt order</button><h2 className="text-2xl font-black tracking-tight text-slate-900">Order #{String(active.order_number).replace(/^#/, '')}</h2><span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold bg-indigo-100 text-indigo-900"><User className="w-3.5 h-3.5" />Packas av: {active.assigned_to || 'Okänd'}</span></div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-slate-700 pt-1"><span className="font-bold text-slate-900">{active.recipient_name}</span><div className="inline-flex flex-wrap items-center gap-2 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1"><MapPin className="w-4 h-4 text-slate-400 shrink-0" /><span className="text-slate-700 font-medium">{active.shipping_address_1}, {active.shipping_postcode} {active.shipping_city} ({active.shipping_country})</span>{active.status === 'packing' && active.assigned_to_id === selectedId && !editingAddress && <button type="button" onClick={() => { setAddress({ shipping_address_1: active.shipping_address_1 || '', shipping_postcode: active.shipping_postcode || '', shipping_city: active.shipping_city || '', shipping_country: active.shipping_country || 'SE' }); setEditingAddress(true); }} className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white hover:bg-amber-50 border border-slate-300 hover:border-amber-400 text-xs font-bold text-slate-700 hover:text-amber-900"><Unlock className="w-3 h-3" />Lås upp</button>}</div>{active.recipient_phone && <span className="inline-flex items-center gap-1 text-slate-600"><Phone className="w-4 h-4 text-slate-400" />{active.recipient_phone}</span>}</div>
              {editingAddress && <div className="flex flex-wrap items-end gap-2 bg-amber-50/80 border border-amber-300 rounded-xl p-2">{[['shipping_address_1', 'Gatuadress', 'w-48'], ['shipping_postcode', 'Postnr', 'w-24'], ['shipping_city', 'Ort', 'w-32'], ['shipping_country', 'Land', 'w-16']].map(([key, label, width]) => <label key={key} className="text-xs font-bold text-amber-950">{label}<input value={address[key] || ''} onChange={e => setAddress(prev => ({ ...prev, [key]: e.target.value }))} className={`${inputClass} block ${width}`} /></label>)}<button disabled={busy} onClick={() => saveAddress(active)} className={greenButton}><Check className="w-3.5 h-3.5" />Spara</button><button onClick={() => setEditingAddress(false)} className={subtleButton}>Avbryt</button></div>}
            </div><div className="flex flex-wrap items-center gap-2.5 shrink-0">{active.status === 'packing' && active.assigned_to_id === selectedId && <><button disabled={busy} onClick={async () => { if (await mutate(active, 'release')) { setOrderId(null); setTab('overview'); notice('Order återförd till Att packa', 'info'); } }} className={`${subtleButton} px-3.5 py-2.5`}>Släpp order (tillbaka till kö)</button><button disabled={busy} onClick={() => complete(active)} className={`inline-flex items-center gap-2 px-6 py-3 rounded-xl text-sm font-extrabold shadow-sm transition-colors cursor-pointer disabled:opacity-40 ${active.items.length > 0 && active.items.every(it => it.picked) ? 'bg-emerald-600 hover:bg-emerald-700 text-white ring-2 ring-emerald-300' : 'bg-slate-200 hover:bg-slate-300 text-slate-700'}`}><CheckCircle2 className="w-5 h-5" />Order klar</button></>}{active.status === 'done' && (active.label_url || active.label_base64) && <button onClick={() => { if (!printLabel(active)) notice('Kunde inte öppna fraktsedeln', 'error'); }} className={darkButton}><Printer className="w-4 h-4" />Skriv ut fraktsedel</button>}</div></div>
            {active.customer_note && <div className="mt-4 p-4 rounded-xl bg-amber-100 border-2 border-amber-500 text-amber-950 flex items-start gap-3 shadow-xs"><AlertCircle className="w-6 h-6 text-amber-700 shrink-0 mt-0.5" /><div className="min-w-0"><div className="text-xs font-black uppercase tracking-wider text-amber-800">Kundnotering / Meddelande från kund:</div><div className="text-base font-extrabold text-slate-950 leading-snug mt-0.5 whitespace-pre-line">{active.customer_note}</div></div></div>}
            <div className="mt-4 pt-3 border-t border-slate-100"><div className="flex items-center justify-between text-xs font-extrabold mb-1.5"><span className="text-slate-600">Plockstatus: {active.items.filter(it => it.picked).length} av {active.items.length} orderrader klara</span><span className={active.items.length && active.items.every(it => it.picked) ? 'text-emerald-600' : 'text-indigo-600'}>{active.items.length ? Math.round(active.items.filter(it => it.picked).length / active.items.length * 100) : 0}%</span></div><div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden"><div className={`h-full transition-all duration-150 ${active.items.length && active.items.every(it => it.picked) ? 'bg-emerald-500' : 'bg-indigo-600'}`} style={{ width: `${active.items.length ? active.items.filter(it => it.picked).length / active.items.length * 100 : 0}%` }} /></div></div>
          </section>
          {earlyComplete && <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"><div className="flex items-center gap-2.5 text-sm text-amber-950"><AlertCircle className="w-5 h-5 text-amber-600 shrink-0" /><span>Det finns fortfarande <strong>{active.items.filter(it => !it.picked).length} oplockade rader</strong>. Vill du markera hela ordern som klar ändå?</span></div><div className="flex gap-2 shrink-0"><button onClick={() => setEarlyComplete(false)} className={subtleButton}>Avbryt</button><button disabled={busy} onClick={() => complete(active, true)} className={greenButton}>Ja, klarmarkera alla</button></div></div>}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
            <section className="bg-white rounded-2xl border-2 border-slate-200 p-4 sm:p-5 shadow-xs"><div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-100"><div className="flex items-center gap-2"><ClipboardList className="w-5 h-5 text-amber-600" /><h3 className="text-base font-extrabold text-slate-900">Att plocka</h3></div><span className="px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-amber-100 text-amber-900">{active.items.filter(it => !it.picked).length} kvar</span></div>{!active.items.some(it => !it.picked) ? <div className="py-12 px-4 text-center rounded-xl bg-emerald-50/60 border border-dashed border-emerald-300"><CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto mb-2" /><div className="text-base font-extrabold text-emerald-950">Alla artiklar är plockade!</div><p className="text-xs text-emerald-700 mt-1 mb-4">Klicka på <strong>Order klar</strong> för att slutföra packningen.</p>{active.status === 'packing' && active.assigned_to_id === selectedId && <button disabled={busy} onClick={() => complete(active)} className={greenButton}><CheckCircle2 className="w-5 h-5" />Order klar</button>}</div> : <div className="space-y-2.5">{active.items.filter(it => !it.picked).map(it => renderItem(active, it, false))}</div>}</section>
            <section className="bg-white rounded-2xl border-2 border-emerald-200/80 p-4 sm:p-5 shadow-xs"><div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-100"><div className="flex items-center gap-2"><ShieldCheck className="w-5 h-5 text-emerald-600" /><h3 className="text-base font-extrabold text-slate-900">Plockade</h3></div><span className="px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-emerald-100 text-emerald-900">{active.items.filter(it => it.picked).length} klara</span></div>{!active.items.some(it => it.picked) ? <div className="py-12 px-4 text-center rounded-xl bg-slate-50 border border-dashed border-slate-200 text-xs font-semibold text-slate-400">Klicka på en vara till vänster när du lagt den i lådan</div> : <div className="space-y-2.5">{active.items.filter(it => it.picked).map(it => renderItem(active, it, true))}</div>}</section>
          </div>
        </div>}
      </main>}

      {/* Admin retains original rounded panels and indigo/amber accents */}
      {tab === 'admin' && admin && <main className="flex-1 max-w-3xl w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
        <section className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs"><div className="mb-4"><h2 className="text-lg font-extrabold text-slate-900">Administrera packare</h2><p className="text-xs text-slate-500 mt-0.5">Lägg till eller ta bort packare som visas på alla datorer. PIN-koder verifieras säkert av servern.</p></div>
          <form onSubmit={addPacker} className="space-y-4"><div className="grid grid-cols-1 sm:grid-cols-2 gap-4"><label className="text-xs font-extrabold text-slate-700">Namn på packare<input value={newName} onChange={e => setNewName(e.target.value)} placeholder="t.ex. Marcus, Sara, Packare 2" className={`${inputClass} w-full mt-1`} /></label><div><div className="flex items-center justify-between mb-1"><label htmlFor="new-pin" className="text-xs font-extrabold text-slate-700">4-siffrig PIN-kod (valfritt)</label><label className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600 cursor-pointer"><input type="checkbox" checked={newPinEnabled} onChange={e => { setNewPinEnabled(e.target.checked); if (!e.target.checked) setNewPin(''); }} />Kräv PIN</label></div><input id="new-pin" type="password" inputMode="numeric" maxLength={4} disabled={!newPinEnabled} value={newPin} onChange={e => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 4))} placeholder={newPinEnabled ? '•••• (4 siffror)' : 'Ingen PIN aktiverad'} className={`${inputClass} w-full font-mono tracking-widest disabled:bg-slate-100`} /></div></div><div className="flex justify-end"><button type="submit" disabled={busy} className={darkButton}><Plus className="w-4 h-4" />{busy ? 'Sparar...' : 'Lägg till packare'}</button></div></form>
        </section>
        <section className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs"><div className="flex items-center justify-between mb-4 gap-3"><h3 className="text-base font-extrabold text-slate-900">Registrerade packare ({packers.length})</h3><span className="text-xs font-semibold text-slate-400">Synkas till alla stationer</span></div><div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">{packers.map(packer => <div key={packer.id} className="p-4 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3"><div className="flex items-center gap-3"><div className={`w-9 h-9 rounded-lg flex items-center justify-center ${packer.id === selectedId ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700'}`}><User className="w-4 h-4" /></div><div><div className="flex items-center gap-2"><span className="text-sm font-extrabold text-slate-900">{packer.name}</span>{packer.id === selectedId && <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-indigo-100 text-indigo-800">Aktiv på denna dator</span>}</div><div className={`text-xs mt-0.5 flex items-center gap-1 ${packer.pinEnabled ? 'text-amber-700 font-semibold' : 'text-slate-400'}`}>{packer.pinEnabled ? <><Lock className="w-3 h-3" />PIN-kod aktiverad (••••)</> : <><Unlock className="w-3 h-3" />Ingen PIN-kod</>}</div></div></div><div className="flex flex-wrap items-center gap-2">{editingPinId === packer.id ? <><input type="password" inputMode="numeric" autoFocus maxLength={4} value={editingPin} onChange={e => setEditingPin(e.target.value.replace(/\D/g, '').slice(0, 4))} placeholder="4 siffror" className={`${inputClass} w-24 font-mono`} /><button disabled={busy} onClick={() => changePin(packer.id, editingPin)} className={greenButton}>Spara</button><button onClick={() => setEditingPinId(null)} className={subtleButton}>Avbryt</button></> : <><button onClick={() => { setEditingPinId(packer.id); setEditingPin(''); }} className={subtleButton}><KeyRound className="w-3.5 h-3.5" />{packer.pinEnabled ? 'Byt PIN' : 'Lägg till PIN'}</button>{packer.pinEnabled && <button disabled={busy} onClick={() => changePin(packer.id, null)} className={`${subtleButton} border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100`}>Ta bort PIN</button>}<button disabled={busy || packers.length <= 1} onClick={() => setConfirmation({ title: 'Ta bort packare?', message: `Vill du ta bort ${packer.name} från packarlistan?`, confirmText: 'Ja, ta bort', tone: 'red', onConfirm: () => saveRoster(packers.filter(p => p.id !== packer.id), `Tog bort ${packer.name}`) })} title="Ta bort packare" className="p-2 rounded-lg border border-slate-200 hover:bg-red-50 hover:border-red-200 text-slate-500 hover:text-red-600 disabled:opacity-30"><Trash2 className="w-4 h-4" /></button></>}</div></div>)}</div></section>
      </main>}

      {/* Original PIN modal styling */}
      {challenge && <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Ange PIN-kod"><div className="bg-white rounded-2xl border border-slate-200 max-w-sm w-full p-6 shadow-xl"><div className="flex items-center justify-between mb-3"><div className="flex items-center gap-2"><div className="w-8 h-8 rounded-lg bg-amber-100 text-amber-800 flex items-center justify-center"><Lock className="w-4 h-4" /></div><h3 className="text-base font-extrabold text-slate-900">Ange PIN-kod</h3></div><button onClick={() => setChallenge(null)} aria-label="Stäng" className="text-slate-400 hover:text-slate-600"><X className="w-5 h-5" /></button></div><p className="text-xs text-slate-600 mb-4 leading-relaxed">Skriv in den 4-siffriga PIN-koden för <strong className="text-slate-900">{challenge.name}</strong> för att byta aktiv packare.</p><form onSubmit={e => { e.preventDefault(); selectPacker(challenge, pin); }} className="space-y-4"><input ref={pinRef} type="password" inputMode="numeric" maxLength={4} value={pin} onChange={e => { setPin(e.target.value.replace(/\D/g, '').slice(0, 4)); setPinError(''); }} placeholder="••••" className="w-full text-center text-2xl font-mono font-black tracking-[0.5em] py-3 rounded-xl border-2 border-slate-300 focus:border-indigo-600 outline-none text-slate-900" />{pinError && <div role="alert" className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs font-bold text-red-700 flex items-start gap-1.5"><AlertCircle className="w-4 h-4 shrink-0" />{pinError}</div>}<div className="flex items-center justify-end gap-2 pt-1"><button type="button" onClick={() => setChallenge(null)} className={subtleButton}>Avbryt</button><button type="submit" disabled={pin.length !== 4} className={darkButton}>Bekräfta PIN</button></div></form></div></div>}

      {/* Original styled import modal */}
      {importOpen && admin && <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Importera order"><div className="bg-white rounded-2xl border border-slate-200 max-w-xl w-full p-6 shadow-xl"><div className="flex items-center justify-between mb-3"><h3 className="text-lg font-extrabold text-slate-900">Importera ordrar från warehouse.packing_queue</h3><button onClick={() => setImportOpen(false)} aria-label="Stäng" className="text-slate-400 hover:text-slate-600"><X className="w-5 h-5" /></button></div><p className="text-xs text-slate-600 mb-3 leading-relaxed">Klistra in en JSON-array med rader från <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">warehouse.packing_queue</code>. Befintliga ordrar skrivs inte över.</p><textarea rows={7} value={importText} onChange={e => setImportText(e.target.value)} placeholder='[{"order_id":10501,"recipient_name":"Erik Svensson","sku":"EC-PRINS-500","product_name":"Prinskorv 500g","quantity_to_pack":2}]' className="w-full p-3 rounded-xl border border-slate-300 font-mono text-xs text-slate-800 focus:outline-none focus:border-slate-500" /><div className="mt-4 flex items-center justify-end gap-2"><button onClick={() => setImportOpen(false)} className={subtleButton}>Avbryt</button><button disabled={busy} onClick={importOrders} className={darkButton}>{busy ? 'Importerar...' : 'Ladda upp till Cosmos DB'}</button></div></div></div>}

      {/* Custom confirmation dialog replaces all window.confirm() popups */}
      {confirmation && <div className="fixed inset-0 z-[60] bg-slate-900/50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="confirm-title"><div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-6 shadow-xl"><div className="flex items-start gap-3"><div className={`w-10 h-10 shrink-0 rounded-xl flex items-center justify-center ${confirmation.tone === 'red' ? 'bg-red-100 text-red-700' : confirmation.tone === 'amber' ? 'bg-amber-100 text-amber-700' : 'bg-indigo-100 text-indigo-700'}`}><AlertCircle className="w-5 h-5" /></div><div><h3 id="confirm-title" className="text-base font-extrabold text-slate-900">{confirmation.title}</h3><p className="text-sm text-slate-600 mt-2 leading-relaxed">{confirmation.message}</p></div></div><div className="flex justify-end gap-2 mt-6"><button onClick={() => setConfirmation(null)} className={subtleButton}>Avbryt</button><button disabled={busy} onClick={confirmAction} className={`${baseButton} px-4 py-2 text-xs text-white ${confirmation.tone === 'red' ? 'bg-red-600 hover:bg-red-700' : confirmation.tone === 'amber' ? 'bg-amber-600 hover:bg-amber-700' : 'bg-indigo-600 hover:bg-indigo-700'}`}>{confirmation.confirmText || 'Bekräfta'}</button></div></div></div>}
    </div>
  );
}
