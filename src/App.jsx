import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Package, ClipboardList, CheckCircle2, ArrowLeft, ArrowRight, User, Search, Upload, AlertCircle, Clock, MapPin, Phone, Check, Play, RotateCcw, Sparkles, X, Layers, ShieldCheck, ChevronDown, Lock, Unlock, Plus, Trash2, Settings, KeyRound, Scale, Split, Printer, History, RefreshCw, Loader2, Terminal } from 'lucide-react';

const PACKER_KEY = 'es_packing_selected_packer_id';
const SESSION_KEY = 'es_packing_session';
const formatTime = value => { const d = new Date(value); return value && !Number.isNaN(d.getTime()) ? d.toLocaleTimeString('sv-SE', { timeZone: 'Europe/Stockholm', hour: '2-digit', minute: '2-digit' }) : '—'; };
const formatCardDateTime = value => { const d = new Date(value); return value && !Number.isNaN(d.getTime()) ? d.toLocaleString('sv-SE', { timeZone: 'Europe/Stockholm', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'; };
const completedNewest = (a, b) => (Date.parse(b.completed_at_utc) || 0) - (Date.parse(a.completed_at_utc) || 0);
const formatLogTime = value => { const d = new Date(value); return value && !Number.isNaN(d.getTime()) ? d.toLocaleTimeString('sv-SE', { timeZone: 'Europe/Stockholm', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : ''; };
const formatDate = value => { const d = new Date(value); return value && !Number.isNaN(d.getTime()) ? d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm', month: 'short', day: 'numeric' }) : '—'; };
const normalize = doc => ({ ...doc, id: String(doc.id ?? doc.order_id), items: (doc.items || []).filter(Boolean).map((it, i) => ({ ...it, line_uid: it.line_uid || it.id || `${doc.id ?? doc.order_id}_${i}`, picked: !!(it.picked ?? it.done) })) });
const weightValue = value => { const text = String(value).trim().replace(',', '.'); if (!/^\d+(\.\d{1,3})?$/.test(text)) return null; const n = Number(text); return Number.isFinite(n) && n > 0 && n <= 10000 ? n : null; };
const ui = {
  subtle: 'inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-bold cursor-pointer disabled:opacity-40',
  dark: 'inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-extrabold cursor-pointer disabled:opacity-40',
  green: 'inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold cursor-pointer disabled:opacity-40',
  input: 'px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 focus:outline-none focus:border-indigo-500',
};
async function api(path, options = {}) {
  const res = await fetch(path, { cache: 'no-store', ...options, headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) } });
  if (res.status === 401) { window.location.assign('/.auth/login/aad?post_login_redirect_uri=/'); throw Error('Inloggning krävs'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = Error(data.message || data.error || `HTTP ${res.status}`); e.status = res.status; throw e; }
  return data;
}
function printLabel(order) {
  if (!order?.label_url && !order?.label_base64) return false;
  let src = order.label_url, object = false;
  if (!src) try { src = URL.createObjectURL(new Blob([Uint8Array.from(atob(order.label_base64), c => c.charCodeAt(0))], { type: 'application/pdf' })); object = true; } catch { return false; }
  document.getElementById('dhl-label-print-frame')?.remove();
  const frame = document.createElement('iframe'); frame.id = 'dhl-label-print-frame'; frame.title = 'Fraktsedel'; frame.style.cssText = 'position:fixed;bottom:0;right:0;width:0;height:0;border:0';
  frame.onload = () => { try { frame.contentWindow?.focus(); frame.contentWindow?.print(); } catch { window.open(src, '_blank', 'noopener,noreferrer'); } };
  frame.src = src; document.body.appendChild(frame);
  setTimeout(() => { frame.remove(); if (object) URL.revokeObjectURL(src); }, 120000);
  return true;
}
function groupImport(rows) {
  const map = new Map();
  for (const row of rows) {
    const id = String(row?.order_id ?? row?.id ?? ''); if (!id) continue;
    if (!map.has(id)) map.set(id, { id, order_id: row.order_id ?? id, order_number: String(row.order_number || id), order_created_utc: row.order_created_utc || new Date().toISOString(), recipient_name: row.recipient_name || '', shipping_address_1: row.shipping_address_1 || '', shipping_postcode: row.shipping_postcode || '', shipping_city: row.shipping_city || '', shipping_country: row.shipping_country || 'SE', recipient_phone: row.recipient_phone || '', customer_note: row.customer_note || row.customer_message || '', items: [] });
    const order = map.get(id), items = Array.isArray(row.items) ? row.items : row.product_name || row.sku ? [row] : [];
    for (const it of items) order.items.push({ line_uid: it.line_uid || `${id}_${order.items.length}`, sku: it.sku || '-', product_name: it.product_name || 'Okänd produkt', quantity_to_pack: Number(it.quantity_to_pack), requires_weight: !!it.requires_weight });
  }
  return [...map.values()];
}
function syncBadge(order) {
  if (order.status !== 'done') return null;
  const label = !!(order.label_url || order.label_base64), status = order.wc_sync_status;
  if (status === 'failed') return { text: 'Synkfel: WooCommerce', color: 'bg-red-100 text-red-800 border-red-200', detail: order.wc_sync_error };
  if (status === 'dry_run') return { text: 'WooCommerce: testläge', color: 'bg-amber-100 text-amber-800 border-amber-200' };
  if (status === 'pending' || status === 'processing') return { text: 'API-process pågår...', color: 'bg-indigo-100 text-indigo-800 border-indigo-200' };
  if (label && status === 'succeeded') return { text: 'DHL bokad • WooCommerce synkad', color: 'bg-emerald-100 text-emerald-800 border-emerald-200' };
  if (label) return { text: 'Fraktsedel klar', color: 'bg-emerald-100 text-emerald-800 border-emerald-200' };
  if (status === 'succeeded') return { text: 'WooCommerce klart • Fraktsedel väntar', color: 'bg-amber-100 text-amber-800 border-amber-200' };
  return { text: 'Fraktsedel saknas / status okänd', color: 'bg-slate-100 text-slate-600 border-slate-200' };
}

function getApiSteps(order) {
  const proc = order.api_process || {};
  const hasLabel = !!(order.label_url || order.label_base64 || order.tracking_number);

  const dhlState = proc.dhl?.status
    || (hasLabel ? 'booked' : (order.wc_sync_status === 'processing' || order.wc_sync_status === 'pending') ? 'calling' : order.wc_sync_status === 'failed' ? 'failed' : 'pending');

  const dhlLabel = proc.dhl?.message
    || (dhlState === 'booked'
      ? `1. Calling DHL — Shipping booked${order.tracking_number ? ` (${order.tracking_number})` : ''}`
      : dhlState === 'calling'
        ? '1. Calling DHL — Waiting on response...'
        : dhlState === 'failed'
          ? `1. Calling DHL — Failed${order.wc_sync_error ? `: ${order.wc_sync_error}` : ''}`
          : '1. Calling DHL — Queued');

  const wcState = proc.woocommerce?.status
    || (order.wc_sync_status === 'succeeded'
      ? 'synced'
      : (order.wc_sync_status === 'processing' || (hasLabel && order.wc_sync_status === 'pending'))
        ? 'updating'
        : order.wc_sync_status === 'failed'
          ? 'failed'
          : 'pending');

  const wcLabel = proc.woocommerce?.message
    || (wcState === 'synced'
      ? '2. Sync to WooCommerce — WooCommerce synced'
      : wcState === 'updating'
        ? '2. Sync to WooCommerce — Updating...'
        : wcState === 'failed'
          ? `2. Sync to WooCommerce — Failed${order.wc_sync_error ? `: ${order.wc_sync_error}` : ''}`
          : '2. Sync to WooCommerce — Waiting');

  const logs = Array.isArray(order.api_log) && order.api_log.length
    ? order.api_log
    : [
        { step: 1, state: dhlState === 'booked' ? 'done' : dhlState === 'calling' ? 'running' : dhlState === 'failed' ? 'error' : 'pending', text: dhlLabel },
        { step: 2, state: wcState === 'synced' ? 'done' : wcState === 'updating' ? 'running' : wcState === 'failed' ? 'error' : 'pending', text: wcLabel },
      ];

  return { dhlState, dhlLabel, wcState, wcLabel, logs };
}

function ApiProcessTracker({ order }) {
  const [logOpen, setLogOpen] = useState(false);
  if (order.status !== 'done') return null;

  const { dhlState, dhlLabel, wcState, wcLabel, logs } = getApiSteps(order);

  const renderStepIcon = (st) => {
    if (st === 'booked' || st === 'synced' || st === 'done') return <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />;
    if (st === 'calling' || st === 'updating' || st === 'running') return <Loader2 className="w-3.5 h-3.5 text-indigo-600 animate-spin shrink-0" />;
    if (st === 'failed' || st === 'error') return <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />;
    return <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />;
  };

  const stepTextClass = (st) => {
    if (st === 'booked' || st === 'synced') return 'text-emerald-900 font-bold';
    if (st === 'calling' || st === 'updating') return 'text-indigo-900 font-bold';
    if (st === 'failed') return 'text-red-800 font-bold';
    return 'text-slate-500 font-medium';
  };

  return (
    <div className="rounded-lg border border-slate-200 bg-white/90 p-2.5 space-y-1.5 text-[11px]">
      <div className="flex items-center justify-between gap-2">
        <span className="font-extrabold uppercase tracking-wider text-slate-500 text-[10px]">API-process</span>
        <button
          type="button"
          onClick={() => setLogOpen(v => !v)}
          className="inline-flex items-center gap-1 text-[10px] font-bold text-indigo-700 hover:text-indigo-900 cursor-pointer"
        >
          <Terminal className="w-3 h-3" />
          {logOpen ? 'Dölj logg' : `Visa logg (${logs.length})`}
        </button>
      </div>

      <div className="space-y-1">
        <div className="flex items-start gap-1.5">
          {renderStepIcon(dhlState)}
          <span className={`leading-tight ${stepTextClass(dhlState)}`}>{dhlLabel}</span>
        </div>
        <div className="flex items-start gap-1.5">
          {renderStepIcon(wcState)}
          <span className={`leading-tight ${stepTextClass(wcState)}`}>{wcLabel}</span>
        </div>
      </div>

      {logOpen && (
        <div className="mt-2 pt-2 border-t border-slate-100 bg-slate-900 text-slate-100 rounded-md p-2 font-mono text-[10px] space-y-1 max-h-36 overflow-y-auto">
          {logs.map((entry, idx) => (
            <div key={idx} className="flex items-start gap-1.5 leading-snug">
              <span className="text-slate-400 shrink-0">{entry.ts ? `[${formatLogTime(entry.ts)}]` : '•'}</span>
              <span className={entry.state === 'error' ? 'text-red-400' : entry.state === 'done' ? 'text-emerald-400' : entry.state === 'running' ? 'text-amber-300' : 'text-slate-300'}>
                {entry.text}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function App() {
  const [orders, setOrders] = useState([]);
  const [historyOrders, setHistoryOrders] = useState([]);
  const [historyNext, setHistoryNext] = useState(null);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [packers, setPackers] = useState([]);
  const [rosterEtag, setRosterEtag] = useState(null);
    const [lanes, setLanes] = useState([null,null,null,null,null]);
    const [laneEtag, setLaneEtag] = useState(null);
    const [laneBusy, setLaneBusy] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [session, setSession] = useState('');
  const [sessionChecking, setSessionChecking] = useState(true);
  const [admin, setAdmin] = useState(false);
  const [tab, setTab] = useState('overview');
  const [orderId, setOrderId] = useState(null);
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [historySearch, setHistorySearch] = useState('');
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
  const [totalWeightInput, setTotalWeightInput] = useState('');
  const [totalWeightDialog, setTotalWeightDialog] = useState(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [newName, setNewName] = useState('');
  const [newPin, setNewPin] = useState('');
  const [newPinEnabled, setNewPinEnabled] = useState(false);
  const [editingPinId, setEditingPinId] = useState(null);
  const [editingPin, setEditingPin] = useState('');
  const [confirmation, setConfirmation] = useState(null);
  const [wooPreview, setWooPreview] = useState(null);
  const [editingOrderId, setEditingOrderId] = useState(null);
  const [editFields, setEditFields] = useState({});
  const [editItems, setEditItems] = useState([]);
  const [blockDialog, setBlockDialog] = useState(null);
  const [blockReason, setBlockReason] = useState('');
  const busyRef = useRef(false), fetchingRef = useRef(false), refreshPendingRef = useRef(false), orderGenerationRef = useRef(0), menuRef = useRef(null), pinRef = useRef(null);
  const notice = useCallback((message, type = 'success') => setToast({ message, type, id: Date.now() }), []);
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(null), 3500); return () => clearTimeout(timer); }, [toast]);
  useEffect(() => { const close = e => { if (!menuRef.current?.contains(e.target)) setPackerMenu(false); }; document.addEventListener('mousedown', close); return () => document.removeEventListener('mousedown', close); }, []);
  useEffect(() => { if (challenge) pinRef.current?.focus(); }, [challenge]);
  useEffect(() => { setWeightKey(null); setEditingAddress(false); setEarlyComplete(false); setTotalWeightDialog(null); setTotalWeightInput(''); }, [orderId]);

  const refreshOrders = useCallback(async () => {
    if (fetchingRef.current || busyRef.current) { refreshPendingRef.current = true; return; }
    fetchingRef.current = true;
    const requestGeneration = orderGenerationRef.current;
    try {
      const docs = await api('/api/orders');
      if (busyRef.current || requestGeneration !== orderGenerationRef.current) {
        refreshPendingRef.current = true;
      } else {
        setOrders(Array.isArray(docs) ? docs.map(normalize) : []);
        setSyncError(''); setLastSync(new Date());
      }
    } catch (e) { setSyncError(e.message); }
    finally {
      fetchingRef.current = false; setLoading(false);
      if (refreshPendingRef.current && !busyRef.current) { refreshPendingRef.current = false; queueMicrotask(() => refreshOrders()); }
    }
  }, []);
  const refreshPackers = useCallback(async () => {
    try { const data = await api('/api/packers'); setPackers(data.packers || []); setRosterEtag(data._etag || null); }
    catch (e) { setSyncError(e.message); }
  }, []);
    const refreshLanes = useCallback(async () => {
      try { const data = await api('/api/packing-lanes'); setLanes(data.lanes || [null,null,null,null,null]); setLaneEtag(data._etag || null); }
      catch (e) { notice(`Kolumner: ${e.message}`, 'error'); }
    }, [notice]);
    const saveLanes = async () => {
      setLaneBusy(true);
      try {
        const data = await api('/api/packing-lanes', { method: 'POST', body: JSON.stringify({ lanes, _etag: laneEtag }) });
        setLanes(data.lanes); setLaneEtag(data._etag); notice('Kolumntilldelning sparad.');
      } catch (e) { notice(e.status === 409 ? 'Någon annan har ändrat kolumnerna. Laddar om.' : e.message, 'error'); await refreshLanes(); }
      finally { setLaneBusy(false); }
    };
    useEffect(() => { if (tab === 'admin') refreshLanes(); }, [tab, refreshLanes]);
  const historyBusyRef = useRef(false);
  const refreshHistory = useCallback(async (continuation = null, append = false) => {
    if (historyBusyRef.current) return;
    historyBusyRef.current = true; setHistoryLoading(true);
    try {
      const params = new URLSearchParams({ pageSize: '50' }); if (continuation) params.set('continuation', continuation);
      const result = await api(`/api/orders/history?${params.toString()}`);
      setHistoryOrders(prev => append ? [...prev, ...(result.orders || []).map(normalize).filter(o => !prev.some(p => p.id === o.id))] : (result.orders || []).map(normalize));
      setHistoryNext(result.continuation || null); setHistoryLoaded(true);
    } catch (e) { notice(`Historik: ${e.message}`, 'error'); }
    finally { historyBusyRef.current = false; setHistoryLoading(false); }
  }, [notice]);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch('/.auth/me', { cache: 'no-store' });
        const me = response.ok ? await response.json() : null;
        if (!cancelled) setAdmin(!!me?.clientPrincipal?.userRoles?.includes('packadmin'));
        const stored = sessionStorage.getItem(SESSION_KEY);
        if (stored) {
          try {
            const result = await api('/api/packers/session', { headers: { 'x-packer-session': stored } });
            if (!cancelled) { setSession(stored); setSelectedId(result.packer.id); localStorage.setItem(PACKER_KEY, result.packer.id); }
          } catch (e) {
            if (!cancelled) { setSession(''); setSelectedId(''); sessionStorage.removeItem(SESSION_KEY); localStorage.removeItem(PACKER_KEY); }
          }
        }
      } finally { if (!cancelled) setSessionChecking(false); }
    })();
    refreshOrders(); refreshPackers();
    // Poll faster (3s) while any completed order is still running its DHL/WooCommerce API pipeline
    const timer = setInterval(() => { if (document.visibilityState === 'visible') refreshOrders(); }, 4000);
    const rosterTimer = setInterval(() => { if (document.visibilityState === 'visible') refreshPackers(); }, 60000);
    const visible = () => { if (document.visibilityState === 'visible') { refreshOrders(); refreshPackers(); } };
    document.addEventListener('visibilitychange', visible);
    return () => { cancelled = true; clearInterval(timer); clearInterval(rosterTimer); document.removeEventListener('visibilitychange', visible); };
  }, [refreshOrders, refreshPackers]);
  useEffect(() => { if (tab === 'history' && admin && !historyLoaded) refreshHistory(); }, [tab, admin, historyLoaded, refreshHistory]);
  const latestOrdersRef = useRef(orders);
  latestOrdersRef.current = orders;
  const isEditLocked = o => !!(o?.edit_lock?.expires_at_utc && Date.parse(o.edit_lock.expires_at_utc) > Date.now());
  const isMyEdit = o => isEditLocked(o) && o.edit_lock.packer_id === selectedId;
  const startEdit = async o => {
    if (editingOrderId) {
      if (String(editingOrderId) === String(o.id)) {
        setOrderId(o.id); setTab('worker');
        return;
      }
      return notice('Avsluta den pågående redigeringen först.', 'error');
    }
    if (o.blocked) return notice('Ordern är blockerad. Endast PackAdmin kan avblockera.', 'error');
    if (isEditLocked(o) && !isMyEdit(o)) return notice(`Redigeras av ${o.edit_lock.packer_name}`, 'error');
    const saved = await mutate(o, 'edit_start');
    if (!saved) return;
    setEditFields(Object.fromEntries(['recipient_name','recipient_phone','customer_note','shipping_address_1','shipping_postcode','shipping_city','shipping_country'].map(k => [k, saved[k] || (k === 'shipping_country' ? 'SE' : '')])));
    setEditItems(saved.items.map(it => ({...it})));
    setEditingOrderId(saved.id); setOrderId(saved.id); setTab('worker');
  };
  const blockOrder = async () => {
    const o = latestOrdersRef.current.find(x => x.id === blockDialog);
    if (!o || !admin || !blockReason.trim()) return notice('Ange en anledning till blockeringen.', 'error');
    const saved = await mutate(o, 'block', { reason: blockReason.trim() });
    if (saved) {
      setBlockDialog(null); setBlockReason('');
      if (editingOrderId === saved.id) { setEditingOrderId(null); setEditFields({}); setEditItems([]); }
      setOrderId(null); setTab('overview'); notice('Order blockerad.');
    }
  };
  const unblockOrder = async o => {
    if (!admin) return;
    const saved = await mutate(o, 'unblock');
    if (saved) notice('Order avblockerad.');
  };
  const saveEdit = async () => {
    const current = latestOrdersRef.current.find(o => o.id === editingOrderId);
    if (!current) return;
    const items = editItems.map(it => ({...it,quantity_to_pack:Number(it.quantity_to_pack),sku:String(it.sku||''),product_name:String(it.product_name||'')}));
    if (!items.length || items.some(it => !it.product_name.trim() || !Number.isSafeInteger(it.quantity_to_pack) || it.quantity_to_pack < 1)) return notice('Ange minst en artikel med namn och giltigt antal.', 'error');
    const saved = await mutate(current, 'edit_save', {fields:editFields,items});
    if (saved) { setEditingOrderId(null);setEditFields({});setEditItems([]);setOrderId(null);setTab('overview');notice('Ändringar sparade.'); }
  };
  const cancelEdit = async () => {
    const current = latestOrdersRef.current.find(o => o.id === editingOrderId);
    if (!current) return;
    if (await mutate(current,'edit_cancel')) {setEditingOrderId(null);setEditFields({});setEditItems([]);setOrderId(null);setTab('overview');notice('Redigering avbruten.','info');}
  };
  useEffect(() => {
    if (!editingOrderId) return;
    const timer=setInterval(() => {
      if (busyRef.current) return;
      const current=latestOrdersRef.current.find(o=>o.id===editingOrderId);
      if (current && isEditLocked(current)) mutate(current,'edit_renew');
    },120000);
    const warn=e=>{e.preventDefault();e.returnValue='';};
    window.addEventListener('beforeunload',warn);
    return ()=>{clearInterval(timer);window.removeEventListener('beforeunload',warn);};
  },[editingOrderId]);
  const selected = packers.find(p => p.id === selectedId);
  const active = orders.find(o => o.id === orderId) || historyOrders.find(o => o.id === orderId);
  const counts = useMemo(() => ({ all: orders.length, to_pack: orders.filter(o => o.status === 'to_pack').length, packing: orders.filter(o => o.status === 'packing').length, done: orders.filter(o => o.status === 'done').length }), [orders]);
  const match = (o, q) => !q || [o.order_number, o.recipient_name, o.shipping_city, o.assigned_to, o.tracking_number, ...(o.items || []).flatMap(it => [it.sku, it.product_name])].some(v => String(v || '').toLowerCase().includes(q));
  const visible = useMemo(() => orders.filter(o => (filter === 'all' || o.status === filter) && match(o, search.trim().toLowerCase())).sort(filter === 'done' ? completedNewest : () => 0), [orders, filter, search]);
  const visibleHistory = useMemo(() => historyOrders.filter(o => match(o, historySearch.trim().toLowerCase())).sort(completedNewest), [historyOrders, historySearch]);
  const queue = useMemo(() => orders.filter(o => o.status === 'to_pack').sort((a, b) => (Date.parse(a.order_created_utc) || 0) - (Date.parse(b.order_created_utc) || 0)), [orders]);

  const selectPacker = async (p, code = '') => {
    try {
      const result = await api('/api/packers/select', { method: 'POST', body: JSON.stringify({ packerId: p.id, pin: code }) });
      setSelectedId(result.packer.id); setSession(result.session); sessionStorage.setItem(SESSION_KEY, result.session); localStorage.setItem(PACKER_KEY, result.packer.id);
      setChallenge(null); setPin(''); setPinError(''); setPackerMenu(false); notice(`Aktiv packare: ${result.packer.name}`, 'info');
    } catch (e) { if (p.pinEnabled) setPinError(e.message === 'INVALID_PIN' ? 'Fel PIN-kod.' : e.message); else notice(e.message, 'error'); }
  };
  const choosePacker = p => { if (editingOrderId) return notice('Avsluta redigeringen innan du byter packare.', 'error'); setPackerMenu(false); if (p.pinEnabled) { setChallenge(p); setPin(''); setPinError(''); } else selectPacker(p); };
  const mutate = async (order, action, changes = {}) => {
    if (busyRef.current) return null;
    if (!session || !selected) { notice('Välj och verifiera aktiv packare först.', 'error'); return null; }
    orderGenerationRef.current += 1;
    busyRef.current = true; setBusy(true);

    // Optimistically show initial API pipeline state on the Completed card immediately
    if (action === 'complete') {
      const nowIso = new Date().toISOString();
      const optimisticOrder = normalize({
        ...order,
        ...changes,
        status: 'done',
        wc_sync_status: 'processing',
        api_process: {
          step: 1,
          dhl: { status: 'calling', message: '1. Calling DHL — Waiting on response...', updated_at: nowIso },
          woocommerce: { status: 'pending', message: '2. Sync to WooCommerce — Waiting...', updated_at: nowIso },
        },
        api_log: [
          { ts: nowIso, step: 1, stage: 'Calling DHL', state: 'running', text: '1. Calling DHL → Waiting on response...' },
        ],
      });
      setOrders(prev => prev.some(o => o.id === optimisticOrder.id) ? prev.map(o => o.id === optimisticOrder.id ? optimisticOrder : o) : [...prev, optimisticOrder]);
    }

    try {
      const saved = normalize(await api('/api/orders', { method: 'POST', headers: { 'x-packer-session': session }, body: JSON.stringify({ id: order.id, _etag: order._etag, action, ...changes }) }));
      setOrders(prev => prev.some(o => o.id === saved.id) ? prev.map(o => o.id === saved.id ? saved : o) : saved.status === 'packing' ? [...prev, saved] : prev);
      setHistoryOrders(prev => prev.map(o => o.id === saved.id ? saved : o).filter(o => o.status === 'done'));
      setSyncError(''); return saved;
    } catch (e) {
      notice(e.status === 409 ? 'Konflikt: ordern har ändrats. Uppdaterar...' : e.message, 'error');
      if (e.status === 403 && e.message === 'PACKER_SESSION_REQUIRED') { setSession(''); setSelectedId(''); sessionStorage.removeItem(SESSION_KEY); localStorage.removeItem(PACKER_KEY); }
      return null;
    } finally {
      busyRef.current = false; setBusy(false);
      refreshPendingRef.current = true;
      refreshOrders();
    }
  };
  const claim = async (o, takeover = false) => {
    if (o.blocked) return notice('Ordern är blockerad.', 'error');
    if (isEditLocked(o) || editingOrderId) return notice('Ordern är låst för redigering.', 'error');
    if (o.status === 'done') { setOrderId(o.id); setTab('worker'); return; }
    if (takeover) { setConfirmation({ title: 'Ta över pågående order?', message: `Order #${o.order_number} packas av ${o.assigned_to || 'en annan packare'}. Vill du ta över?`, label: 'Ja, ta över', color: 'indigo', run: async () => { const saved = await mutate(o, 'takeover'); if (saved) { setOrderId(saved.id); setTab('worker'); } } }); return; }
    const saved = await mutate(o, 'claim'); if (saved) { setOrderId(saved.id); setTab('worker'); }
  };
  const toggle = async (o, it, picked) => {
    if (picked && it.requires_weight && weightValue(it.actual_weight_kg ?? '') === null) { setWeightKey(it.line_uid); setWeightText(''); notice('Fyll i obligatorisk vikt först.', 'error'); return; }
    await mutate(o, 'update', { items: o.items.map(x => x.line_uid === it.line_uid ? { ...x, picked } : x) });
  };
  const openWeight = async (o, it) => {
    if (it.quantity_to_pack > 1) {
      const id = crypto.randomUUID();
      const items = o.items.flatMap(x => x.line_uid === it.line_uid ? [{ ...x, quantity_to_pack: x.quantity_to_pack - 1 }, { ...x, line_uid: id, parent_line_uid: it.line_uid, quantity_to_pack: 1, picked: false, requires_weight: true, actual_weight_kg: null }] : [x]);
      if (await mutate(o, 'update', { items })) { setWeightKey(id); setWeightText(''); notice(`Delade ut 1x ${it.product_name} för vägning`, 'info'); }
    } else { setWeightKey(it.line_uid); setWeightText(it.actual_weight_kg == null ? '' : String(it.actual_weight_kg)); }
  };
  const saveWeight = async (o, it) => {
    const value = weightValue(weightText); if (value === null) { notice('Ange giltig vikt i kg (högst tre decimaler).', 'error'); return; }
    if (await mutate(o, 'update', { items: o.items.map(x => x.line_uid === it.line_uid ? { ...x, actual_weight_kg: value, requires_weight: true } : x) })) { setWeightKey(null); notice(`Vikt sparad: ${value} kg`); }
  };
  const complete = async (o, force = false, suppliedWeight = null) => {
    if (o.items.some(it => it.requires_weight && weightValue(it.actual_weight_kg ?? '') === null)) { notice('En eller flera artiklar saknar obligatorisk vikt.', 'error'); return; }
    const items = force ? o.items.map(it => ({ ...it, picked: true })) : o.items;
    if (items.some(it => !it.picked)) { setEarlyComplete(true); return; }
    const weight = weightValue(suppliedWeight ?? totalWeightInput);
    if (weight === null) { setTotalWeightDialog({ id: o.id, force }); return; }
    const saved = await mutate(o, 'complete', { items, total_weighed_kg: weight });
    if (saved) {
      setTotalWeightDialog(null); setEarlyComplete(false); setOrderId(null); setTab('overview');
      notice(`Order #${o.order_number} klar. Totalvikt ${weight} kg.`, 'success');
    }
  };
  const saveAddress = async o => { if (await mutate(o, 'update', { address })) { setEditingAddress(false); notice('Leveransadress uppdaterad'); } };
  const saveRoster = async (list, message) => {
    if (busyRef.current) return false;
    busyRef.current = true; setBusy(true);
    try { const data = await api('/api/packers', { method: 'POST', body: JSON.stringify({ packers: list, _etag: rosterEtag }) }); setPackers(data.packers); setRosterEtag(data._etag); notice(message); return true; }
    catch (e) { notice(e.status === 409 ? 'Packarlistan har ändrats. Laddar om.' : e.message, 'error'); await refreshPackers(); return false; }
    finally { busyRef.current = false; setBusy(false); }
  };
  const addPacker = async e => {
    e.preventDefault(); const name = newName.trim();
    if (!name || packers.some(p => p.name.toLowerCase() === name.toLowerCase())) { notice('Ange ett unikt namn.', 'error'); return; }
    if (newPinEnabled && !/^\d{4}$/.test(newPin)) { notice('PIN måste vara fyra siffror.', 'error'); return; }
    if (await saveRoster([...packers, { id: `packer_${crypto.randomUUID().replaceAll('-', '')}`, name, ...(newPinEnabled ? { newPin } : {}) }], `Lade till ${name}`)) { setNewName(''); setNewPin(''); setNewPinEnabled(false); }
  };
  const changePin = async (id, newValue) => {
    if (newValue !== null && !/^\d{4}$/.test(newValue)) { notice('PIN måste vara fyra siffror.', 'error'); return; }
    if (await saveRoster(packers.map(p => p.id === id ? { ...p, newPin: newValue } : p), 'PIN uppdaterad')) { setEditingPinId(null); setEditingPin(''); }
  };
  const importOrders = async () => {
    try {
      const parsed = JSON.parse(importText), grouped = groupImport(Array.isArray(parsed) ? parsed : [parsed]);
      if (!grouped.length) throw Error('Inga giltiga orderrader.');
      setBusy(true);
      const result = await api('/api/orders/import', { method: 'POST', body: JSON.stringify(grouped) });
      notice(`Importerade ${result.created}, hoppade över ${result.skipped}, fel ${result.errors.length}.`, result.errors.length ? 'error' : 'success');
      setImportOpen(false); setImportText('');
    } catch (e) { notice(`Importfel: ${e.message}`, 'error'); }
    finally { setBusy(false); refreshPendingRef.current = true; refreshOrders(); }
  };
  const confirmAction = async () => { const action = confirmation?.run; setConfirmation(null); if (action) await action(); };

  const previewWooOrder = async o => {
    setBusy(true);
    try {
      const result = await api('api/orders/woo-preview', { method: 'POST', headers: { 'x-packer-session': session }, body: JSON.stringify({ id: o.id, _etag: o._etag }) });
      setWooPreview({ ...result, id: o.id, order_number: o.order_number });
    } catch (e) { notice(`WooCommerce: ${e.message}`, 'error'); }
    finally { setBusy(false); }
  };
  const applyWooOrder = async () => {
    if (!wooPreview) return;
    setBusy(true);
    try {
      await api('api/orders/woo-apply', { method: 'POST', headers: { 'x-packer-session': session }, body: JSON.stringify({ id: wooPreview.id, _etag: wooPreview._etag, fingerprint: wooPreview.fingerprint }) });
      setWooPreview(null);
      await refreshOrders();
      notice('Orderrader synkade från WooCommerce. Ordern är fortfarande blockerad.');
    } catch (e) { setWooPreview(null); notice(`Synk misslyckades: ${e.message}. Förhandsgranska igen.`, 'error'); }
    finally { setBusy(false); }
  };
  const renderCard = o => {
    const total = o.items.reduce((sum, it) => sum + Number(it.quantity_to_pack || 0), 0), done = o.items.filter(it => it.picked).reduce((sum, it) => sum + Number(it.quantity_to_pack || 0), 0);
    const other = o.status === 'packing' && o.assigned_to_id !== selectedId;
    const badge = syncBadge(o);
    const blocked = !!o.blocked;
    return <article key={o.id} className={`rounded-xl border transition-colors p-4 flex flex-col justify-between gap-3 shadow-xs ${o.status === 'packing' ? 'border-indigo-300 ring-1 ring-indigo-100 bg-white' : o.status === 'done' ? 'border-emerald-200 bg-emerald-50/20' : 'border-slate-200 bg-white hover:border-slate-300'}`}>
      <div><div className="flex justify-between items-center gap-2 mb-2"><div className="flex items-center gap-2"><strong className="text-lg font-extrabold tracking-tight text-slate-900">#{String(o.order_number || o.id).replace(/^#/, '')}</strong><span className="inline-flex gap-1 items-center text-xs text-slate-500 bg-slate-100 px-2 py-0.5 rounded-md"><Clock className="w-3 h-3"/>{formatCardDateTime(o.order_created_utc)}</span></div><span className="inline-flex items-center gap-2 shrink-0">{o.status === 'to_pack' && !blocked && <button disabled={busy || (isEditLocked(o) && !isMyEdit(o))} onClick={() => startEdit(o)} className="shrink-0 inline-flex items-center justify-center px-3 py-1 rounded-lg border-2 border-red-400 bg-red-100 text-red-900 text-xs font-extrabold shadow-sm hover:bg-red-200 hover:border-red-600 hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 transition-all disabled:opacity-40 disabled:cursor-not-allowed">{editingOrderId === o.id || isMyEdit(o) ? 'Återuppta' : 'Ändra'}</button>}<span className={`shrink-0 text-xs font-bold px-2.5 py-0.5 rounded-full border ${o.status === 'to_pack' ? 'bg-amber-100 text-amber-800 border-amber-200' : o.status === 'packing' ? 'bg-indigo-100 text-indigo-800 border-indigo-200' : 'bg-emerald-100 text-emerald-800 border-emerald-200'}`}>{o.status === 'to_pack' ? 'Att packa' : o.status === 'packing' ? o.assigned_to || 'Pågår' : '✓ Klar'}</span></span>{blocked && <span className="text-xs font-black text-red-800 bg-red-100 border border-red-300 px-2 py-1 rounded">BLOCKERAD</span>}{o.status === 'done' && <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-100 px-2.5 py-0.5 text-xs font-extrabold text-emerald-900"><User className="w-3.5 h-3.5"/>Packad av: {o.completed_by || 'Ej registrerad'}</span>}{isEditLocked(o) && <span className="text-xs font-bold text-red-700">Redigeras</span>}</div>
      <div className="text-sm font-semibold text-slate-800">{o.recipient_name}</div><div className="text-xs text-slate-500 flex items-center gap-1 mt-0.5"><MapPin className="w-3.5 h-3.5"/>{o.shipping_postcode} {o.shipping_city} ({o.shipping_country})</div>
      {o.customer_note && <div className="mt-2.5 p-2 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex gap-1.5"><AlertCircle className="w-4 h-4 text-amber-600 shrink-0"/><strong>{o.customer_note}</strong></div>}
      <div className="mt-3 pt-2.5 border-t border-slate-100 space-y-1">{o.items.slice(0,3).map(it => <div key={it.line_uid} className="flex items-center justify-between gap-2 text-xs"><span className={`truncate ${it.picked ? 'line-through text-slate-400' : 'font-medium text-slate-700'}`}>{it.product_name}{it.actual_weight_kg != null ? ` (${it.actual_weight_kg} kg)` : ''}</span><b className={`px-1.5 py-0.5 rounded ${it.picked ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-800'}`}>{it.quantity_to_pack}x</b></div>)}{o.items.length > 3 && <p className="text-xs text-slate-400">+ {o.items.length - 3} fler orderrader...</p>}</div>
      </div>
      {blocked && <div className="rounded-lg border border-red-300 bg-red-50 p-2 text-xs font-bold text-red-900">Blockerad: {o.block_reason || 'Utredning pågår'}</div>}{badge && <div title={badge.detail || ''} className={`self-start text-[11px] font-bold px-2 py-1 rounded-lg border ${badge.color}`}>{badge.text}</div>}
      <ApiProcessTracker order={o} />
      <div className="flex items-center justify-between gap-2 pt-2"><span className={`text-xs font-semibold ${o.status === 'packing' ? 'text-indigo-700' : 'text-slate-500'}`}>{o.status === 'packing' ? `Plockat: ${done} / ${total} st` : `${o.items.length} rader (${total} st)`}</span><div className="flex gap-1.5">
        {o.status === 'to_pack' && <button disabled={busy || blocked || isEditLocked(o)} className={ui.dark} onClick={() => claim(o)}><Play className="w-3.5 h-3.5"/>Plocka order</button>}
        {o.status === 'packing' && <button disabled={busy || blocked} className={`${ui.dark} ${other ? '!bg-indigo-50 !text-indigo-800 border border-indigo-300 hover:!bg-indigo-100' : '!bg-indigo-600 hover:!bg-indigo-700'}`} onClick={() => claim(o, other)}>{other ? 'Ta över / Öppna' : 'Fortsätt packa'}<ArrowRight className="w-3.5 h-3.5"/></button>}
        {blocked && admin && <button disabled={busy} className={ui.subtle} onClick={() => previewWooOrder(o)}>Synka från WooCommerce</button>}{blocked && admin && <button disabled={busy} className={ui.subtle} onClick={() => unblockOrder(o)}>Avblockera order</button>}{o.status === 'done' && <>{(o.label_url || o.label_base64) && <button className={ui.dark} onClick={() => { if (!printLabel(o)) notice('Kunde inte öppna fraktsedeln.', 'error'); }}><Printer className="w-3.5 h-3.5"/>Fraktsedel</button>}{admin && <button disabled={busy} className={ui.subtle} onClick={() => setConfirmation({ title: 'Öppna klar order igen?', message: `Order #${o.order_number} öppnas för kontroll. WooCommerce påverkas inte automatiskt.`, label: 'Ja, öppna igen', color: 'amber', run: async () => { if (await mutate(o, 'reopen')) { setOrderId(o.id); setTab('worker'); } } })}><RotateCcw className="w-3.5 h-3.5"/>Öppna igen</button>}</>}
      </div></div>
    </article>;
  };
  const renderItem = (o, it, picked) => {
    const canEdit = !o.blocked && o.status === 'packing' && o.assigned_to_id === selectedId;
    const hasWeight = it.actual_weight_kg !== null && it.actual_weight_kg !== undefined;
    return <div key={it.line_uid} className={`rounded-xl border-2 transition-colors ${picked ? 'border-emerald-200 bg-emerald-50/50' : it.requires_weight && !hasWeight ? 'border-amber-400 bg-amber-50/30' : 'border-slate-200 bg-white hover:border-emerald-400'}`}><div className="p-3.5 sm:p-4 flex items-center justify-between gap-3"><button disabled={busy || !canEdit} onClick={() => toggle(o,it,!picked)} className="flex-1 text-left flex items-center gap-3.5 min-w-0 group disabled:opacity-60"><div className={`w-14 h-14 rounded-xl text-white flex flex-col items-center justify-center shrink-0 ${picked ? 'bg-emerald-600' : 'bg-slate-900 group-hover:bg-emerald-600'}`}><span className="text-xl font-black leading-none">{it.quantity_to_pack}x</span><span className="text-[10px] font-bold uppercase opacity-75 mt-0.5">antal</span></div><div className="min-w-0"><div className="flex flex-wrap gap-2 items-center"><span className="text-xs font-mono font-bold text-slate-500">Art.nr: {it.sku}</span>{hasWeight && <span className="bg-indigo-100 text-indigo-900 px-2 py-0.5 rounded-md text-xs font-extrabold">{it.actual_weight_kg} kg</span>}</div><div className="text-base font-extrabold text-slate-900 leading-snug mt-0.5">{it.product_name}</div></div></button><div className="flex gap-2 shrink-0">{!picked && <button disabled={busy || !canEdit} className={ui.subtle} title="Väg artikel" onClick={() => openWeight(o,it)}>{it.quantity_to_pack > 1 ? <Split className="w-4 h-4"/> : <Scale className="w-4 h-4"/>}<span className="hidden sm:inline">{it.quantity_to_pack > 1 ? 'Väg 1 st' : hasWeight ? 'Ändra vikt' : 'Ange vikt'}</span></button>}<button disabled={busy || !canEdit} className="w-10 h-10 rounded-xl border border-slate-200 text-slate-500 hover:bg-emerald-600 hover:text-white flex items-center justify-center disabled:opacity-40" onClick={() => toggle(o,it,!picked)}>{picked ? <ArrowLeft className="w-5 h-5"/> : <Check className="w-5 h-5"/>}</button></div></div>
      {!picked && weightKey === it.line_uid && <div className="px-4 pb-3.5 pt-2 border-t border-amber-200 bg-amber-50/70 flex flex-wrap gap-2 items-center"><Scale className="w-4 h-4 text-amber-700"/><label className="text-xs font-extrabold text-amber-950" htmlFor={`weight-${it.line_uid}`}>Vikt (kg):</label><input id={`weight-${it.line_uid}`} autoFocus inputMode="decimal" className="w-28 px-2.5 py-1.5 rounded-lg border-2 border-amber-400 font-mono font-extrabold text-sm" value={weightText} onChange={e => setWeightText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') saveWeight(o,it); if (e.key === 'Escape') setWeightKey(null); }}/><button disabled={busy || !canEdit} className={ui.green} onClick={() => saveWeight(o,it)}>Spara vikt</button><button className={ui.subtle} onClick={() => setWeightKey(null)}>Stäng</button></div>}
    </div>;
  };
  const overviewColumns = (data, historical = false) => <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-start">{[
    ['to_pack','Att packa','bg-slate-100/80 border-slate-200/80','bg-amber-500','bg-amber-100 text-amber-900','Inga ordrar väntar på att packas'],
    ['packing','Packas nu','bg-indigo-50/50 border-indigo-200/70','bg-indigo-600','bg-indigo-100 text-indigo-900','Ingen order packas just nu'],
    ['done',historical ? 'Historik / Packade' : 'Klara / Packade','bg-emerald-50/40 border-emerald-200/70','bg-emerald-600','bg-emerald-100 text-emerald-900',historical ? 'Inga äldre klarmarkerade ordrar' : 'Inga ordrar klara idag'],
  ].map(([status,label,column,dot,badge,empty]) => { const list = data.filter(o => o.status === status).sort(status === 'done' ? completedNewest : () => 0); return <section key={status} className={`rounded-2xl p-3.5 border ${column}`}><div className="flex justify-between items-center px-1 mb-3"><div className="flex gap-2 items-center"><span className={`w-2.5 h-2.5 rounded-full ${dot}`}/><h2 className="text-sm font-extrabold uppercase tracking-wider text-slate-800">{label}</h2></div><span className={`px-2.5 py-0.5 rounded-full text-xs font-extrabold ${badge}`}>{list.length}</span></div><div className="space-y-3">{list.map(renderCard)}{!list.length && <div className="bg-white/70 rounded-xl border border-dashed border-slate-300 p-8 text-center text-xs font-semibold text-slate-400">{empty}</div>}</div></section>; })}</div>;

  return <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col font-sans antialiased">
    <header className="bg-white border-b border-slate-200 sticky top-0 z-30"><div className="max-w-7xl mx-auto px-4 sm:px-6 min-h-16 py-2 flex flex-wrap gap-3 items-center justify-between"><div className="flex items-center gap-3"><div className="w-9 h-9 rounded-lg bg-slate-900 text-white flex items-center justify-center font-black text-sm">EC</div><div><div className="flex items-center gap-2"><h1 className="text-base sm:text-lg font-extrabold tracking-tight">Eldsberga Chark</h1><span className="hidden sm:inline text-xs text-slate-400 font-semibold">| Packstation</span></div><div className={`text-[11px] font-semibold flex items-center gap-1.5 ${syncError ? 'text-red-600' : 'text-emerald-700'}`}><span className={`w-2 h-2 rounded-full ${syncError ? 'bg-red-500' : 'bg-emerald-500 animate-pulse'}`}/>{syncError || `Azure Cosmos Live (${orders.length} ordrar) ${lastSync ? '• ' + formatTime(lastSync) : ''}`}</div></div></div>
    <nav className="flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200"><button onClick={() => setTab('overview')} className={`flex items-center gap-2 px-3 sm:px-4 py-2 rounded-lg text-sm font-bold ${tab === 'overview' ? 'bg-white shadow-xs' : 'text-slate-600 hover:text-slate-900'}`}><Layers className="w-4 h-4"/>Översikt<span className="bg-slate-200 px-1.5 rounded text-xs">{counts.to_pack + counts.packing}</span></button><button onClick={() => setTab('worker')} className={`flex items-center gap-2 px-3 sm:px-4 py-2 rounded-lg text-sm font-bold ${tab === 'worker' ? 'bg-slate-900 text-white shadow-xs' : 'text-slate-600'}`}><Package className="w-4 h-4"/>Packa</button>{<><button onClick={() => setTab('admin')} className={`flex items-center gap-2 px-3 sm:px-4 py-2 rounded-lg text-sm font-bold ${tab === 'admin' ? 'bg-white shadow-xs' : 'text-slate-600'}`}><Settings className="w-4 h-4"/>Admin</button>{admin && <button onClick={() => setTab('history')} className={`flex items-center gap-2 px-3 sm:px-4 py-2 rounded-lg text-sm font-bold ${tab === 'history' ? 'bg-white shadow-xs' : 'text-slate-600'}`}><History className="w-4 h-4"/>Historik</button>}</>}</nav>
    <div className="flex items-center gap-2"><div className="relative" ref={menuRef}><button onClick={() => setPackerMenu(v => !v)} className="flex gap-2 items-center bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg px-3 py-1.5 text-xs font-bold"><User className="w-4 h-4 text-indigo-600"/>{selected?.name || 'Välj packare'}{selected?.pinEnabled && <Lock className="w-3 h-3"/>}<ChevronDown className="w-3.5 h-3.5"/></button>{packerMenu && <div className="absolute right-0 mt-2 w-64 bg-white rounded-xl border shadow-xl z-50"><div className="px-3 py-2 text-[11px] font-extrabold uppercase text-slate-400 border-b">Välj aktiv packare</div>{packers.map(p => <button key={p.id} className={`w-full px-3.5 py-2.5 text-left text-sm flex items-center justify-between ${p.id === selectedId ? 'bg-indigo-50 text-indigo-900 font-extrabold' : 'hover:bg-slate-50'}`} onClick={() => choosePacker(p)}><span>{p.name}</span><span className="flex gap-1 items-center">{p.pinEnabled && <Lock className="w-3 h-3 text-amber-600"/>}{p.id === selectedId && <Check className="w-4 h-4 text-indigo-600"/>}</span></button>)}</div>}</div>{admin && <button className={`${ui.subtle} hidden md:inline-flex`} onClick={() => setImportOpen(true)}><Upload className="w-3.5 h-3.5"/>Importera kö</button>}</div></div></header>
    {toast && <div role="status" aria-live="polite" className="fixed bottom-5 right-5 left-5 sm:left-auto z-50 flex items-center gap-2.5 px-4 py-3 rounded-xl shadow-lg border border-slate-200 bg-white text-sm font-bold"><span>{toast.type === 'error' ? <AlertCircle className="w-5 h-5 text-red-600"/> : toast.type === 'info' ? <Sparkles className="w-5 h-5 text-indigo-600"/> : <CheckCircle2 className="w-5 h-5 text-emerald-600"/>}</span>{toast.message}<button onClick={() => setToast(null)}><X className="w-4 h-4 text-slate-400"/></button></div>}
    {!sessionChecking && !session && <div className="max-w-7xl w-full mx-auto mt-4 px-4 sm:px-6"><div className="bg-amber-50 border border-amber-300 rounded-xl p-3 text-sm font-semibold text-amber-900 flex gap-2"><AlertCircle className="w-5 h-5"/>Välj en packare för att kunna ändra ordrar.</div></div>}
    {editingOrderId && tab !== 'worker' && <div className="max-w-7xl w-full mx-auto mt-3 px-4 sm:px-6"><div className="bg-red-50 border-2 border-red-300 rounded-xl p-3 flex flex-wrap items-center justify-between gap-3"><p className="text-sm font-bold text-red-900">Order #{orders.find(o => o.id === editingOrderId)?.order_number || editingOrderId} redigeras fortfarande. Spara eller avbryt för att låsa upp.</p><div className="flex gap-2"><button disabled={busy} className={ui.subtle} onClick={() => {setOrderId(editingOrderId);setTab('worker');}}>Återuppta redigering</button><button disabled={busy} className={ui.subtle} onClick={cancelEdit}>Avbryt och lås upp</button></div></div></div>}
      {tab === 'overview' && <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6"><div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-6"><div className="flex flex-wrap items-center gap-2">{[['all','Alla ordrar','bg-slate-900 text-white border-slate-900'],['to_pack','Att packa','bg-amber-500 text-white border-amber-500'],['packing','Packas nu','bg-indigo-600 text-white border-indigo-600'],['done','Klara idag','bg-emerald-600 text-white border-emerald-600']].map(([id,label,selectedClass]) => <button key={id} onClick={() => setFilter(id)} className={`px-3.5 py-2 rounded-lg text-xs font-extrabold border ${filter === id ? selectedClass : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}>{label} ({counts[id]})</button>)}</div><div className="relative w-full lg:w-80"><Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"/><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Sök ordernr, kund, SKU eller packare..." className="w-full pl-9 pr-8 py-2 bg-white border border-slate-200 rounded-lg text-sm"/>{search && <button onClick={() => setSearch('')} className="absolute right-2 top-2"><X className="w-4 h-4"/></button>}</div></div>{loading ? <div className="bg-white rounded-xl border p-12 text-center text-slate-500">Ansluter till Azure Cosmos DB...</div> : filter === 'all' ? overviewColumns(visible) : <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">{visible.map(renderCard)}{!visible.length && <div className="col-span-full p-10 bg-white border rounded-xl text-center text-slate-500">Inga ordrar matchar ditt filter.</div>}</div>}</main>}
    {tab === 'history' && admin && <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6"><div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-6"><div><h2 className="text-xl font-black text-slate-900 flex items-center gap-2"><History className="w-5 h-5 text-emerald-600"/>Historik • Packade ordrar</h2><p className="text-xs text-slate-500 mt-1">Alla äldre färdigpackade ordrar, sorterade efter slutförandedatum. Ladda fler för att se hela historiken.</p></div><div className="flex gap-2 items-center"><div className="relative"><Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"/><input value={historySearch} onChange={e => setHistorySearch(e.target.value)} placeholder="Sök i laddad historik..." className="pl-9 pr-3 py-2 bg-white border border-slate-200 rounded-lg text-sm w-56 sm:w-72"/></div><button disabled={historyLoading} className={ui.subtle} onClick={() => refreshHistory()}><RefreshCw className="w-4 h-4"/>Uppdatera</button></div></div><div className="bg-emerald-50/40 rounded-2xl border border-emerald-200/70 p-4">
  <div className="flex items-center justify-between mb-4">
    <div className="flex items-center gap-2">
      <span className="w-2.5 h-2.5 rounded-full bg-emerald-600" />
      <h2 className="text-sm font-extrabold uppercase tracking-wider text-emerald-950">
        Historik / Packade
      </h2>
    </div>

    <span className="px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-emerald-100 text-emerald-900">
      {visibleHistory.length}
    </span>
  </div>

  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
    {visibleHistory.map(renderCard)}
  </div>

  {!visibleHistory.length && !historyLoading && (
    <div className="bg-white/70 rounded-xl border border-dashed border-emerald-200 p-10 text-center text-sm font-semibold text-slate-500">
      Inga historiska ordrar att visa.
    </div>
  )}
</div><div className="flex justify-center mt-6">{historyLoading ? <span className="text-sm text-slate-500">Laddar historik...</span> : historyNext ? <button className={ui.dark} onClick={() => refreshHistory(historyNext, true)}>Ladda fler historiska ordrar</button> : historyLoaded ? <span className="text-sm font-semibold text-slate-500">Alla historiska ordrar har laddats ({historyOrders.length})</span> : null}</div></main>}
    {tab === 'worker' && <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6">{editingOrderId && active ? <div className="max-w-5xl mx-auto space-y-5">
<section className="bg-red-50 border-2 border-red-200 rounded-2xl p-5 flex flex-wrap justify-between gap-3"><div><h2 className="text-xl font-black text-red-900">Ändra order #{active.order_number}</h2><p className="text-sm font-bold text-red-700">Ordern är låst för packning tills ändringarna sparas eller avbryts.</p></div><div className="flex gap-2">{admin && <button disabled={busy} onClick={() => {setBlockReason('');setBlockDialog(active.id);}} className="px-3 py-2 rounded-lg bg-red-700 hover:bg-red-800 text-white text-xs font-extrabold">Blockera order</button>}<button disabled={busy} onClick={cancelEdit} className={ui.subtle}>Avbryt</button><button disabled={busy || !isMyEdit(active)} onClick={saveEdit} className={ui.green}><Check className="w-4 h-4"/>Spara ändringar</button></div></section>
<section className="bg-white border rounded-2xl p-5"><h3 className="font-extrabold mb-4">Kund och leveransuppgifter</h3><div className="grid grid-cols-1 sm:grid-cols-2 gap-4">{[['recipient_name','Namn'],['recipient_phone','Telefon'],['shipping_address_1','Gatuadress'],['shipping_postcode','Postnummer'],['shipping_city','Ort'],['shipping_country','Land']].map(([key,label])=><label key={key} className="text-sm font-bold">{label}<input className={`${ui.input} block w-full mt-1`} value={editFields[key]||''} onChange={e=>setEditFields(f=>({...f,[key]:e.target.value}))}/></label>)}<label className="sm:col-span-2 text-sm font-bold">Kundnoteringar<textarea rows={4} className={`${ui.input} block w-full mt-1`} value={editFields.customer_note||''} onChange={e=>setEditFields(f=>({...f,customer_note:e.target.value}))}/></label></div></section>
<section className="bg-white border rounded-2xl p-5"><h3 className="font-extrabold mb-4">Artiklar ({editItems.length})</h3><div className="space-y-3">{editItems.map(it=><div key={it.line_uid} className="p-3 rounded-xl border bg-slate-50 grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_8rem_6rem_auto] gap-3 items-end"><label className="text-xs font-bold">Produktnamn<input className={`${ui.input} block w-full mt-1`} value={it.product_name||''} onChange={e=>setEditItems(a=>a.map(x=>x.line_uid===it.line_uid?{...x,product_name:e.target.value}:x))}/></label><label className="text-xs font-bold">Art.nr<input className={`${ui.input} block w-full mt-1`} value={it.sku||''} onChange={e=>setEditItems(a=>a.map(x=>x.line_uid===it.line_uid?{...x,sku:e.target.value}:x))}/></label><label className="text-xs font-bold">Antal<input type="number" min="1" max="10000" step="1" className={`${ui.input} block w-full mt-1`} value={it.quantity_to_pack} onChange={e=>setEditItems(a=>a.map(x=>x.line_uid===it.line_uid?{...x,quantity_to_pack:e.target.value}:x))}/></label><button disabled={editItems.length===1} className="px-3 py-2 rounded-lg bg-red-100 border border-red-200 text-red-800 text-xs font-bold disabled:opacity-40" onClick={()=>setEditItems(a=>a.filter(x=>x.line_uid!==it.line_uid))}><Trash2 className="w-4 h-4 inline"/> Ta bort</button><label className="sm:col-span-full text-xs font-bold flex items-center gap-2"><input type="checkbox" checked={!!it.requires_weight} onChange={e=>setEditItems(a=>a.map(x=>x.line_uid===it.line_uid?{...x,requires_weight:e.target.checked}:x))}/> Kräver vägning</label></div>)}</div><button className={`${ui.subtle} mt-4 !bg-emerald-50 !text-emerald-800`} onClick={()=>setEditItems(a=>[...a,{line_uid:crypto.randomUUID(),sku:'',product_name:'',quantity_to_pack:1,picked:false,requires_weight:false,actual_weight_kg:null}])}><Plus className="w-4 h-4"/>Lägg till artikel</button></section>
<div className="flex justify-end gap-2"><button disabled={busy} onClick={cancelEdit} className={ui.subtle}>Avbryt</button><button disabled={busy || !isMyEdit(active)} onClick={saveEdit} className={ui.green}>Spara ändringar</button></div></div> : !active ? <div className="max-w-3xl mx-auto bg-white rounded-2xl border border-slate-200 p-6"><div className="flex justify-between items-center gap-3 mb-4"><div><h2 className="text-lg font-extrabold">Välj nästa order att packa</h2><p className="text-sm text-slate-500">Sorterat med äldsta order först. Packare: <b>{selected?.name || 'Ej vald'}</b></p></div><button className={ui.subtle} onClick={() => setTab('overview')}>Till översikt</button></div><h3 className="text-xs font-extrabold uppercase text-indigo-700 mb-2">Pågående packning</h3><div className="space-y-2 mb-6">{orders.filter(o => o.status === 'packing').map(o => <button key={o.id} disabled={busy} className="w-full p-4 border border-indigo-200 rounded-xl bg-indigo-50/60 text-left hover:bg-indigo-100 flex justify-between" onClick={() => claim(o,o.assigned_to_id !== selectedId)}><span><b>#{o.order_number}</b> • {o.recipient_name} • {o.assigned_to}</span><ArrowRight className="w-4 h-4 text-indigo-700"/></button>)}</div><h3 className="text-xs font-extrabold uppercase text-slate-500 mb-2">Väntar i kö ({counts.to_pack})</h3><div className="space-y-2.5">{queue.map((o,i) => <button key={o.id} disabled={busy || o.blocked || isEditLocked(o)} className={`w-full p-4 rounded-xl border flex justify-between items-center gap-3 text-left ${i === 0 ? 'border-amber-300 bg-amber-50/40' : 'border-slate-200 bg-white hover:bg-slate-50'}`} onClick={() => claim(o)}><div><b>#{o.order_number}</b>{i === 0 && <span className="bg-amber-500 text-white rounded px-2 py-0.5 ml-2 text-[11px] font-extrabold">NÄSTA I TUR</span>}<p className="text-sm text-slate-600">{o.recipient_name} • {o.shipping_city} • {formatDate(o.order_created_utc)} {formatTime(o.order_created_utc)}</p>{o.customer_note && <p className="text-xs text-amber-800 font-bold">{o.customer_note}</p>}</div><span className="px-4 py-2.5 bg-slate-900 text-white rounded-xl text-xs font-extrabold flex gap-1 items-center"><Play className="w-3.5 h-3.5"/>Starta</span></button>)}</div></div> : <div className="space-y-5"><section className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs"><div className="flex flex-col lg:flex-row justify-between gap-4"><div className="space-y-2"><div className="flex flex-wrap items-center gap-2.5"><button className="text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 px-2.5 py-1.5 rounded-lg flex gap-1 items-center" onClick={() => setOrderId(null)}><ArrowLeft className="w-3.5 h-3.5"/>Byt order</button><h2 className="text-2xl font-black">Order #{active.order_number}</h2><span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold bg-indigo-100 text-indigo-900"><User className="w-3.5 h-3.5"/>Packas av: {active.assigned_to || 'Okänd'}</span></div><div className="flex flex-wrap gap-3 items-center text-sm"><b>{active.recipient_name}</b><div className="inline-flex flex-wrap gap-2 items-center bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1"><MapPin className="w-4 h-4 text-slate-400"/>{active.shipping_address_1}, {active.shipping_postcode} {active.shipping_city} ({active.shipping_country}){active.status === 'packing' && active.assigned_to_id === selectedId && !editingAddress && <button className="bg-white border rounded text-xs px-2 py-0.5 font-bold hover:bg-amber-50" onClick={() => startEdit(active)}><Unlock className="w-3 h-3 inline"/> Lås upp</button>}</div>{active.recipient_phone && <span className="flex gap-1 items-center"><Phone className="w-4 h-4"/>{active.recipient_phone}</span>}</div></div><div className="flex flex-wrap gap-2 items-start">{active.status === 'packing' && !active.blocked && active.assigned_to_id === selectedId && <><label className="flex items-center gap-2 text-sm font-extrabold">Totalvikt (kg): <input aria-label="Totalvikt i kilogram" inputMode="decimal" placeholder="t.ex. 12,5" value={totalWeightInput} onChange={e => setTotalWeightInput(e.target.value)} className="w-28 rounded-lg border-2 border-amber-300 px-2 py-2 text-sm" /></label><button disabled={busy} className={ui.subtle} onClick={async () => { if (await mutate(active,'release')) { setOrderId(null); setTab('overview'); notice('Order återförd till kön','info'); } }}>Släpp order (tillbaka till kö)</button><button disabled={busy} className={`${ui.green} px-6 py-3 text-sm`} onClick={() => complete(active)}><CheckCircle2 className="w-5 h-5"/>Order klar</button></>}{active.status === 'done' && (active.label_url || active.label_base64) && <button className={ui.dark} onClick={() => printLabel(active)}><Printer className="w-4 h-4"/>Fraktsedel</button>}</div></div>
      {editingAddress && <div className="mt-3 p-3 bg-amber-50 border border-amber-300 rounded-xl flex flex-wrap gap-2 items-end">{[['shipping_address_1','Gatuadress'],['shipping_postcode','Postnr'],['shipping_city','Ort'],['shipping_country','Land']].map(([key,label]) => <label key={key} className="text-xs font-bold">{label}<input className={`${ui.input} block w-36`} value={address[key] || ''} onChange={e => setAddress(d => ({ ...d, [key]: e.target.value }))}/></label>)}<button disabled={busy} className={ui.green} onClick={() => saveAddress(active)}>Spara</button><button className={ui.subtle} onClick={() => setEditingAddress(false)}>Avbryt</button></div>}
      {active.customer_note && <div className="mt-4 p-4 rounded-xl bg-amber-100 border-2 border-amber-500 flex gap-3 text-amber-950"><AlertCircle className="w-6 h-6 shrink-0"/><div><p className="text-xs font-black uppercase text-amber-800">Kundnotering / Meddelande från kund:</p><p className="font-extrabold text-base whitespace-pre-line">{active.customer_note}</p></div></div>}
      {syncBadge(active) && <div className={`inline-block mt-4 px-3 py-2 rounded-lg border text-xs font-bold ${syncBadge(active).color}`}>{syncBadge(active).text}</div>}
      {active.status === 'done' && <div className="mt-3 max-w-md"><ApiProcessTracker order={active} /></div>}
      <div className="mt-4 pt-3 border-t"><div className="flex justify-between text-xs font-extrabold mb-1.5"><span>Plockstatus: {active.items.filter(it => it.picked).length} av {active.items.length} orderrader klara</span><span>{active.items.length ? Math.round(active.items.filter(it => it.picked).length / active.items.length * 100) : 0}%</span></div><div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden"><div className="h-full bg-indigo-600" style={{ width: `${active.items.length ? active.items.filter(it => it.picked).length / active.items.length * 100 : 0}%` }}/></div></div></section>
      {earlyComplete && <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3"><p className="text-sm font-bold text-amber-950">Det finns fortfarande {active.items.filter(it => !it.picked).length} oplockade rader. Markera hela ordern som klar ändå?</p><div className="flex gap-2"><button className={ui.subtle} onClick={() => setEarlyComplete(false)}>Avbryt</button><button disabled={busy} className={ui.green} onClick={() => complete(active,true)}>Ja, klarmarkera alla</button></div></div>}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start"><section className="bg-white rounded-2xl border-2 border-slate-200 p-4 sm:p-5"><div className="flex justify-between items-center pb-3 mb-3 border-b"><h3 className="font-extrabold flex items-center gap-2"><ClipboardList className="w-5 h-5 text-amber-600"/>Att plocka</h3><span className="bg-amber-100 text-amber-900 rounded-full px-2.5 py-0.5 text-xs font-extrabold">{active.items.filter(it => !it.picked).length} kvar</span></div><div className="space-y-2.5">{active.items.filter(it => !it.picked).map(it => renderItem(active,it,false))}{active.items.every(it => it.picked) && <div className="py-12 text-center bg-emerald-50 border border-dashed border-emerald-300 rounded-xl"><CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto mb-2"/><p className="font-extrabold text-emerald-900">Alla artiklar är plockade!</p></div>}</div></section><section className="bg-white rounded-2xl border-2 border-emerald-200 p-4 sm:p-5"><div className="flex justify-between items-center pb-3 mb-3 border-b"><h3 className="font-extrabold flex items-center gap-2"><ShieldCheck className="w-5 h-5 text-emerald-600"/>Plockade</h3><span className="bg-emerald-100 text-emerald-900 rounded-full px-2.5 py-0.5 text-xs font-extrabold">{active.items.filter(it => it.picked).length} klara</span></div><div className="space-y-2.5">{active.items.filter(it => it.picked).map(it => renderItem(active,it,true))}{!active.items.some(it => it.picked) && <div className="py-12 text-center bg-slate-50 border border-dashed border-slate-200 rounded-xl text-xs text-slate-400">Klicka på en vara till vänster när du lagt den i lådan</div>}</div></section></div>
    </div>}</main>}
    {tab === 'admin' && <main className="flex-1 max-w-3xl w-full mx-auto px-4 sm:px-6 py-6 space-y-6"><section className="bg-white rounded-2xl border border-indigo-200 p-6">
      <h2 className="text-lg font-extrabold mb-1">Tilldela kolumn</h2>
      <p className="text-xs text-slate-500 mb-4">Fem fasta kolumner. Tilldelningen ligger kvar tills någon sparar en ändring.</p>
      <div className="space-y-3">{lanes.map((id, i) => <label key={i} className="flex items-center gap-4 text-sm font-bold"><span className="w-24">Kolumn {i+1}</span><select className={`${ui.input} flex-1`} value={id || ''} onChange={e => setLanes(prev => prev.map((x,j) => j === i ? (e.target.value || null) : x))}><option value="">Ej tilldelad</option>{packers.filter(p => p.id === id || !lanes.includes(p.id)).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>)}</div>
      <div className="flex justify-end gap-2 mt-4"><button className={ui.subtle} disabled={laneBusy} onClick={refreshLanes}>Ladda om</button><button className={ui.green} disabled={laneBusy} onClick={saveLanes}>Spara kolumner</button></div>
    </section>{admin && <><section className="bg-white rounded-2xl border border-slate-200 p-6"><h2 className="text-lg font-extrabold">Administrera packare</h2><p className="text-xs text-slate-500 mt-1 mb-4">Lägg till eller ta bort packare och hantera PIN-koder. Historik finns i fliken bredvid Admin.</p><form onSubmit={addPacker} className="grid grid-cols-1 sm:grid-cols-2 gap-4"><label className="text-xs font-extrabold">Namn på packare<input className={`${ui.input} block w-full mt-1`} value={newName} onChange={e => setNewName(e.target.value)} placeholder="t.ex. Marcus, Sara, Packare 2"/></label><div><label className="flex items-center justify-between text-xs font-extrabold">4-siffrig PIN-kod <span className="flex gap-1 items-center"><input type="checkbox" checked={newPinEnabled} onChange={e => { setNewPinEnabled(e.target.checked); if (!e.target.checked) setNewPin(''); }}/>Kräv PIN</span></label><input type="password" inputMode="numeric" maxLength={4} disabled={!newPinEnabled} className={`${ui.input} block w-full mt-1 disabled:bg-slate-100`} value={newPin} onChange={e => setNewPin(e.target.value.replace(/\D/g,'').slice(0,4))}/></div><div className="sm:col-span-2 flex justify-end"><button disabled={busy} className={ui.dark}><Plus className="w-4 h-4"/>Lägg till packare</button></div></form></section><section className="bg-white rounded-2xl border border-slate-200 p-6"><h3 className="font-extrabold mb-4">Registrerade packare ({packers.length})</h3><div className="divide-y border rounded-xl">{packers.map(p => <div key={p.id} className="p-4 flex flex-wrap justify-between gap-3 items-center"><div className="flex items-center gap-3"><div className={`w-9 h-9 rounded-lg flex items-center justify-center ${p.id === selectedId ? 'bg-indigo-600 text-white' : 'bg-slate-100'}`}><User className="w-4 h-4"/></div><div><b className="text-sm">{p.name}</b><p className="text-xs text-slate-500">{p.pinEnabled ? '🔒 PIN-kod aktiverad' : 'Ingen PIN-kod'}</p></div></div><div className="flex flex-wrap gap-2">{editingPinId === p.id ? <><input autoFocus type="password" inputMode="numeric" maxLength={4} value={editingPin} onChange={e => setEditingPin(e.target.value.replace(/\D/g,'').slice(0,4))} className={`${ui.input} w-24`}/><button disabled={busy} className={ui.green} onClick={() => changePin(p.id,editingPin)}>Spara</button><button className={ui.subtle} onClick={() => setEditingPinId(null)}>Avbryt</button></> : <><button className={ui.subtle} onClick={() => { setEditingPinId(p.id); setEditingPin(''); }}><KeyRound className="w-4 h-4"/>{p.pinEnabled ? 'Byt PIN' : 'Lägg till PIN'}</button>{p.pinEnabled && <button disabled={busy} className={`${ui.subtle} !bg-amber-50 !text-amber-800`} onClick={() => changePin(p.id,null)}>Ta bort PIN</button>}<button disabled={busy || packers.length <= 1} className={ui.subtle} onClick={() => setConfirmation({ title: 'Ta bort packare?', message: `Vill du ta bort ${p.name}?`, label: 'Ja, ta bort', color: 'red', run: () => saveRoster(packers.filter(x => x.id !== p.id),`Tog bort ${p.name}`) })}><Trash2 className="w-4 h-4"/></button></>}</div></div>)}</div></section></>}</main>}
    {challenge && <div role="dialog" aria-modal="true" aria-label="Ange PIN-kod" className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"><form className="bg-white rounded-2xl border max-w-sm w-full p-6 shadow-xl space-y-4" onSubmit={e => { e.preventDefault(); selectPacker(challenge,pin); }}><div className="flex gap-2 items-center"><div className="bg-amber-100 text-amber-800 rounded-lg p-2"><Lock className="w-4 h-4"/></div><h3 className="font-extrabold">Ange PIN-kod</h3></div><p className="text-xs text-slate-600">Ange den 4-siffriga PIN-koden för <b>{challenge.name}</b>.</p><input ref={pinRef} type="password" inputMode="numeric" maxLength={4} className="w-full text-center text-2xl font-mono font-black tracking-[0.5em] py-3 rounded-xl border-2 border-slate-300 focus:border-indigo-600" value={pin} onChange={e => { setPin(e.target.value.replace(/\D/g,'').slice(0,4)); setPinError(''); }}/>{pinError && <p role="alert" className="bg-red-50 border border-red-200 rounded-lg p-2 text-xs font-bold text-red-700">{pinError}</p>}<div className="flex justify-end gap-2"><button type="button" className={ui.subtle} onClick={() => setChallenge(null)}>Avbryt</button><button disabled={pin.length !== 4} className={ui.dark}>Bekräfta PIN</button></div></form></div>}
    {importOpen && admin && <div role="dialog" aria-modal="true" aria-label="Importera order" className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"><div className="bg-white rounded-2xl border max-w-xl w-full p-6 shadow-xl"><h3 className="text-lg font-extrabold mb-3">Importera ordrar från warehouse.packing_queue</h3><p className="text-xs text-slate-600 mb-3">Klistra in JSON-array. Befintliga ordrar skrivs inte över.</p><textarea rows={7} className="w-full p-3 rounded-xl border border-slate-300 font-mono text-xs" value={importText} onChange={e => setImportText(e.target.value)}/><div className="flex justify-end gap-2 mt-4"><button className={ui.subtle} onClick={() => setImportOpen(false)}>Avbryt</button><button disabled={busy} className={ui.dark} onClick={importOrders}>Importera</button></div></div></div>}
    {blockDialog && admin && <div role="dialog" aria-modal="true" aria-label="Blockera order" className="fixed inset-0 z-[60] bg-slate-900/60 flex items-center justify-center p-4"><div className="bg-white rounded-xl p-6 w-full max-w-md space-y-4"><h3 className="text-lg font-extrabold">Blockera order</h3><p className="text-sm">Ordern kan inte packas förrän PackAdmin avblockerar den. Osparade ändringar i redigeraren sparas inte.</p><label className="block text-sm font-bold">Anledning<textarea rows={3} maxLength={500} value={blockReason} onChange={e => setBlockReason(e.target.value)} className={`${ui.input} block w-full mt-2`} /></label><div className="flex justify-end gap-2"><button className={ui.subtle} onClick={() => setBlockDialog(null)}>Avbryt</button><button disabled={busy || !blockReason.trim()} className="px-4 py-2 rounded-lg bg-red-700 text-white font-bold disabled:opacity-40" onClick={blockOrder}>Bekräfta blockering</button></div></div></div>}
      {wooPreview && <div role="dialog" aria-modal="true" className="fixed inset-0 z-[70] bg-slate-900/60 flex items-center justify-center p-4"><div className="bg-white rounded-2xl p-6 w-full max-w-xl max-h-[85vh] overflow-auto shadow-xl"><h3 className="font-extrabold text-lg">Synka order #{wooPreview.order_number} från WooCommerce?</h3><p className="text-sm text-slate-600 my-3">Endast artiklar och antal importeras till Cosmos DB. WooCommerce ändras inte. Ordern förblir blockerad.</p><div className="space-y-2">{wooPreview.changes.length ? wooPreview.changes.map((c,i) => <div key={i} className="border rounded-lg p-2 text-sm"><b>{c.kind === 'added' ? 'Tillagd' : c.kind === 'removed' ? 'Borttagen' : 'Ändrad'}:</b> {c.name} ({c.before} → {c.after})</div>) : <p>Inga ändringar hittades.</p>}</div><p className="text-xs text-amber-800 mt-3">Ändrade antal återställer plockstatus för berörda rader.</p><div className="flex justify-end gap-2 mt-5"><button className={ui.subtle} disabled={busy} onClick={() => setWooPreview(null)}>Avbryt</button><button className={ui.dark} disabled={busy || !wooPreview.changes.length} onClick={applyWooOrder}>Bekräfta synkronisering</button></div></div></div>}
      {totalWeightDialog && <div role="dialog" aria-modal="true" aria-labelledby="total-weight-title" className="fixed inset-0 z-[75] bg-slate-900/60 flex items-center justify-center p-4"><div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl space-y-4"><h3 id="total-weight-title" className="text-lg font-extrabold">Totalvikt saknas</h3><p className="text-sm text-slate-700">Ange orderns totala vikt i kilogram innan den kan markeras som klar och skickas till DHL.</p><label className="block text-sm font-bold">Totalvikt (kg)<input autoFocus inputMode="decimal" placeholder="t.ex. 12,5" value={totalWeightInput} onChange={e => setTotalWeightInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !busy && weightValue(totalWeightInput) !== null) { const order = orders.find(x => x.id === totalWeightDialog.id); if (order) complete(order, totalWeightDialog.force, totalWeightInput); } }} className={`${ui.input} mt-2 w-full`} /></label><div className="flex justify-end gap-2"><button disabled={busy} className={ui.subtle} onClick={() => setTotalWeightDialog(null)}>Tillbaka</button><button disabled={busy || weightValue(totalWeightInput) === null} className={ui.green} onClick={() => { const order = orders.find(x => x.id === totalWeightDialog.id); if (order) complete(order, totalWeightDialog.force, totalWeightInput); }}>Order klar</button></div></div></div>}
      {confirmation && <div role="dialog" aria-modal="true" aria-labelledby="confirm-title" className="fixed inset-0 z-[60] bg-slate-900/50 flex items-center justify-center p-4"><div className="bg-white rounded-2xl border max-w-md w-full p-6 shadow-xl"><div className="flex gap-3"><div className={`p-2 rounded-xl self-start ${confirmation.color === 'red' ? 'bg-red-100 text-red-700' : 'bg-indigo-100 text-indigo-700'}`}><AlertCircle className="w-5 h-5"/></div><div><h3 id="confirm-title" className="font-extrabold">{confirmation.title}</h3><p className="text-sm text-slate-600 mt-2">{confirmation.message}</p></div></div><div className="flex justify-end gap-2 mt-6"><button className={ui.subtle} onClick={() => setConfirmation(null)}>Avbryt</button><button disabled={busy} className={`${ui.dark} ${confirmation.color === 'red' ? '!bg-red-600' : '!bg-indigo-600'}`} onClick={confirmAction}>{confirmation.label}</button></div></div></div>}
  </div>;
}
