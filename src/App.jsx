import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Package,
  ClipboardList,
  CheckCircle2,
  ArrowLeft,
  ArrowRight,
  User,
  Search,
  Upload,
  AlertCircle,
  Clock,
  MapPin,
  Phone,
  Check,
  Play,
  RotateCcw,
  Sparkles,
  X,
  Layers,
  ShieldCheck,
  ChevronDown,
  Lock,
  Unlock,
  Plus,
  Trash2,
  Settings,
  KeyRound,
  Scale,
  Split,
  Printer,
} from 'lucide-react';

const WORKER_ID_STORAGE_KEY = 'es_packing_selected_packer_id';
const WORKER_NAME_STORAGE_KEY = 'es_packing_worker_name';
const POLL_INTERVAL_MS = 2000;

const DEFAULT_PACKERS = [
  { id: 'packer_default_1', name: 'Packare 1', pinEnabled: false, pin: '' },
];

// ============================================================================
// UTILITY HELPERS
// ============================================================================
function formatShortTime(isoString) {
  if (!isoString) return '—';
  try {
    const d = new Date(isoString);
    return d.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '—';
  }
}

function formatShortDate(isoString) {
  if (!isoString) return '';
  try {
    const d = new Date(isoString);
    return d.toLocaleDateString('sv-SE', { month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

function triggerLabelPrint(order) {
  if (!order) return false;
  let pdfSrc = order.label_url || null;

  if (!pdfSrc && order.label_base64) {
    try {
      const byteChars = atob(order.label_base64);
      const byteNumbers = new Array(byteChars.length);
      for (let i = 0; i < byteChars.length; i++) {
        byteNumbers[i] = byteChars.charCodeAt(i);
      }
      const blob = new Blob([new Uint8Array(byteNumbers)], { type: 'application/pdf' });
      pdfSrc = URL.createObjectURL(blob);
    } catch (err) {
      console.error('Base64 PDF decode error:', err);
      return false;
    }
  }

  if (!pdfSrc) return false;

  const existing = document.getElementById('dhl-label-print-frame');
  if (existing) existing.remove();

  const iframe = document.createElement('iframe');
  iframe.id = 'dhl-label-print-frame';
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.src = pdfSrc;

  iframe.onload = () => {
    try {
      iframe.contentWindow.focus();
      iframe.contentWindow.print();
    } catch {
      window.open(pdfSrc, '_blank', 'noopener,noreferrer');
    }
  };

  document.body.appendChild(iframe);
  return true;
}

function groupFlatQueueRowsToOrders(rows) {
  const map = new Map();
  rows.forEach((row) => {
    if (!row || typeof row !== 'object') return;
    const rawId = row.order_id ?? row.orderId ?? row.id;
    if (!rawId) return;
    const docId = String(rawId);

    if (!map.has(docId)) {
      map.set(docId, {
        id: docId,
        order_id: Number(rawId) || docId,
        order_number: String(row.order_number || docId),
        order_created_utc: row.order_created_utc || new Date().toISOString(),
        recipient_name: row.recipient_name || 'Okänd mottagare',
        shipping_address_1: row.shipping_address_1 || '',
        shipping_postcode: row.shipping_postcode || '',
        shipping_city: row.shipping_city || '',
        shipping_country: row.shipping_country || 'SE',
        recipient_phone: row.recipient_phone || '',
        customer_note: String(
          row.customer_note || row.customer_message || row.order_note || row.note || ''
        ).trim(),
        status: 'to_pack',
        assigned_to: null,
        items: [],
      });
    }

    const orderObj = map.get(docId);
    if (Array.isArray(row.items)) {
      row.items.filter(Boolean).forEach((it) => {
        orderObj.items.push({
          sku: String(it.sku || '-'),
          product_name: String(it.product_name || 'Okänd produkt'),
          quantity_to_pack: Number(it.quantity_to_pack || 1),
          picked: Boolean(it.picked ?? it.done ?? false),
          actual_weight_kg: it.actual_weight_kg ?? null,
          requires_weight: Boolean(it.requires_weight ?? false),
        });
      });
    } else if (row.product_name || row.sku) {
      orderObj.items.push({
        sku: String(row.sku || '-'),
        product_name: String(row.product_name || 'Okänd produkt'),
        quantity_to_pack: Number(row.quantity_to_pack || 1),
        picked: false,
        actual_weight_kg: row.actual_weight_kg ?? null,
        requires_weight: Boolean(row.requires_weight ?? false),
      });
    }
  });

  return Array.from(map.values());
}

// ============================================================================
// MAIN APPLICATION COMPONENT
// ============================================================================
export default function App() {
  // Azure Cosmos DB Live State
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [syncError, setSyncError] = useState(null);
  const [lastSyncTime, setLastSyncTime] = useState(null);

  // Role State (packadmin vs packer)
  const [isPackAdmin, setIsPackAdmin] = useState(false);

  // Navigation State ('overview' | 'worker' | 'admin')
  const [activeTab, setActiveTab] = useState('overview');
  const [activeOrderId, setActiveOrderId] = useState(null);

  // Shared Packers Roster & Active Selected Packer State
  const [packers, setPackers] = useState(DEFAULT_PACKERS);
  const [selectedPackerId, setSelectedPackerId] = useState(
    () => localStorage.getItem(WORKER_ID_STORAGE_KEY) || 'packer_default_1'
  );
  const [workerName, setWorkerName] = useState(
    () => localStorage.getItem(WORKER_NAME_STORAGE_KEY) || 'Packare 1'
  );

  // Header Packer Dropdown & PIN Verification Modal State
  const [showPackerDropdown, setShowPackerDropdown] = useState(false);
  const [pinChallengePacker, setPinChallengePacker] = useState(null);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');
  const dropdownRef = useRef(null);
  const pinInputRef = useRef(null);

  // Inline Address Edit State (for Active Order)
  const [isEditingAddress, setIsEditingAddress] = useState(false);
  const [addressDraft, setAddressDraft] = useState({
    shipping_address_1: '',
    shipping_postcode: '',
    shipping_city: '',
    shipping_country: 'SE',
  });

  // Inline Item Weight Editing State (keyed by item._key)
  const [weightDrafts, setWeightDrafts] = useState({});
  const [activeWeightKey, setActiveWeightKey] = useState(null);

  // Admin Tab Form State
  const [newPackerName, setNewPackerName] = useState('');
  const [newPackerPinEnabled, setNewPackerPinEnabled] = useState(false);
  const [newPackerPin, setNewPackerPin] = useState('');
  const [adminFormError, setAdminFormError] = useState('');
  const [savingPackers, setSavingPackers] = useState(false);
  const [editingPinId, setEditingPinId] = useState(null);
  const [editingPinValue, setEditingPinValue] = useState('');

  // Overview Filter & Search State
  const [statusFilter, setStatusFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');

  // UI Modals & Toast Feedback
  const [toast, setToast] = useState(null);
  const [showImportModal, setShowImportModal] = useState(false);
  const [importJsonText, setImportJsonText] = useState('');
  const [importError, setImportError] = useState('');
  const [confirmEarlyComplete, setConfirmEarlyComplete] = useState(false);
  const [busyAction, setBusyAction] = useState(false);

  const pendingWritesRef = useRef(0);

  const showToast = useCallback((message, type = 'success') => {
    setToast({ message, type, id: Date.now() });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  // Check Entra ID roles for packadmin visibility
  useEffect(() => {
    fetch('/.auth/me', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const roles = data?.clientPrincipal?.userRoles || [];
        setIsPackAdmin(roles.includes('packadmin'));
      })
      .catch(() => setIsPackAdmin(false));
  }, []);

  // Reset inline address/weight edit states when switching orders
  useEffect(() => {
    setIsEditingAddress(false);
    setActiveWeightKey(null);
    setWeightDrafts({});
  }, [activeOrderId]);

  // Close packer dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setShowPackerDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Auto-focus PIN input when PIN modal opens
  useEffect(() => {
    if (pinChallengePacker && pinInputRef.current) {
      pinInputRef.current.focus();
    }
  }, [pinChallengePacker]);

  // ============================================================================
  // 1. FETCH ORDERS & PACKERS ROSTER FROM COSMOS DB
  // ============================================================================
  const fetchPackers = useCallback(async () => {
    try {
      const res = await fetch('/api/packers', { cache: 'no-store' });
      if (res.status === 401 || res.status === 403) return;
      if (!res.ok) return;
      const data = await res.json();
      const list =
        Array.isArray(data?.packers) && data.packers.length > 0
          ? data.packers.filter(Boolean)
          : DEFAULT_PACKERS;
      setPackers(list);

      setSelectedPackerId((currentId) => {
        const match = list.find((p) => p.id === currentId);
        if (match) {
          setWorkerName(match.name);
          localStorage.setItem(WORKER_NAME_STORAGE_KEY, match.name);
          return match.id;
        }
        const fallback = list[0];
        setWorkerName(fallback.name);
        localStorage.setItem(WORKER_ID_STORAGE_KEY, fallback.id);
        localStorage.setItem(WORKER_NAME_STORAGE_KEY, fallback.name);
        return fallback.id;
      });
    } catch (err) {
      console.error('Packers fetch error:', err);
    }
  }, []);

  const fetchOrders = useCallback(async (isInitial = false) => {
    if (pendingWritesRef.current > 0 && !isInitial) return;
    try {
      const res = await fetch('/api/orders', { cache: 'no-store' });
      if (res.status === 401 || res.status === 403) {
        window.location.href = '/.auth/login/aad?post_login_redirect_uri=/';
        return;
      }
      if (!res.ok) throw new Error(`API-fel (${res.status})`);
      const data = await res.json();

      if (pendingWritesRef.current === 0 || isInitial) {
        const normalized = (Array.isArray(data) ? data : [])
          .filter((doc) => doc && typeof doc === 'object' && (doc.id || doc.order_id))
          .map((doc) => ({
            ...doc,
            id: String(doc.id ?? doc.order_id),
            assigned_to: doc.assigned_to ?? doc.claimedBy ?? '',
            customer_note: String(
              doc.customer_note || doc.customer_message || doc.order_note || doc.note || ''
            ).trim(),
            items: (doc.items || [])
              .filter(Boolean)
              .map((it, idx) => ({
                ...it,
                _key: it.line_uid || it.id || `${doc.id}_${it.sku || idx}_${idx}`,
                picked: Boolean(it.picked ?? it.done ?? false),
                actual_weight_kg: it.actual_weight_kg ?? null,
              })),
          }));
        setOrders(normalized);
      }

      setSyncError(null);
      setLastSyncTime(new Date());
    } catch (err) {
      console.error('Cosmos fetch error:', err);
      setSyncError(err.message || 'Kunde inte nå /api/orders');
    } finally {
      if (isInitial) setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchOrders(true);
    fetchPackers();
    const timer = setInterval(() => {
      fetchOrders(false);
      fetchPackers();
    }, POLL_INTERVAL_MS * 2);
    return () => clearInterval(timer);
  }, [fetchOrders, fetchPackers]);

  // ============================================================================
  // 2. PACKER SELECTION & 4-DIGIT PIN VERIFICATION LOGIC
  // ============================================================================
  const applySelectedPacker = (packer) => {
    setSelectedPackerId(packer.id);
    setWorkerName(packer.name);
    localStorage.setItem(WORKER_ID_STORAGE_KEY, packer.id);
    localStorage.setItem(WORKER_NAME_STORAGE_KEY, packer.name);
    setShowPackerDropdown(false);
    setPinChallengePacker(null);
    setPinInput('');
    setPinError('');
    showToast(`Aktiv packare: ${packer.name}`, 'info');
  };

  const handleSelectPackerFromDropdown = (packer) => {
    setShowPackerDropdown(false);
    if (packer.id === selectedPackerId) return;

    if (packer.pinEnabled && packer.pin) {
      setPinChallengePacker(packer);
      setPinInput('');
      setPinError('');
    } else {
      applySelectedPacker(packer);
    }
  };

  const handleVerifyPinSubmit = (e) => {
    if (e) e.preventDefault();
    if (!pinChallengePacker) return;

    if (pinInput.trim() === String(pinChallengePacker.pin).trim()) {
      applySelectedPacker(pinChallengePacker);
    } else {
      setPinError(
        `Fel PIN-kod för ${pinChallengePacker.name}. Tidigare packare (${workerName}) behålls.`
      );
      setPinInput('');
      if (pinInputRef.current) pinInputRef.current.focus();
    }
  };

  const handleCancelPinChallenge = () => {
    setPinChallengePacker(null);
    setPinInput('');
    setPinError('');
  };

  // ============================================================================
  // 3. ADMIN PACKER MANAGEMENT HANDLERS
  // ============================================================================
  const persistPackersList = async (updatedList, successMsg) => {
    setSavingPackers(true);
    try {
      const res = await fetch('/api/packers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packers: updatedList }),
      });
      if (!res.ok) throw new Error(`Kunde inte spara packarlista (${res.status})`);
      const saved = await res.json();
      const finalList = Array.isArray(saved?.packers) ? saved.packers : updatedList;
      setPackers(finalList);
      if (successMsg) showToast(successMsg, 'success');
    } catch (err) {
      console.error('Save packers error:', err);
      showToast(err.message || 'Fel vid sparande av packare', 'error');
    } finally {
      setSavingPackers(false);
    }
  };

  const handleAddPacker = async (e) => {
    e.preventDefault();
    setAdminFormError('');
    const cleanName = newPackerName.trim();
    if (!cleanName) {
      setAdminFormError('Ange ett namn för packaren.');
      return;
    }
    if (packers.some((p) => p.name.toLowerCase() === cleanName.toLowerCase())) {
      setAdminFormError('Det finns redan en packare med det namnet.');
      return;
    }
    if (newPackerPinEnabled && !/^\d{4}$/.test(newPackerPin)) {
      setAdminFormError('PIN-koden måste vara exakt 4 siffror (0–9).');
      return;
    }

    const newEntry = {
      id: `packer_${Date.now()}`,
      name: cleanName,
      pinEnabled: newPackerPinEnabled,
      pin: newPackerPinEnabled ? newPackerPin : '',
    };

    const updated = [...packers, newEntry];
    await persistPackersList(updated, `Lade till packare: ${cleanName}`);
    setNewPackerName('');
    setNewPackerPinEnabled(false);
    setNewPackerPin('');
  };

  const handleRemovePacker = async (packerToRemove) => {
    if (packers.length <= 1) {
      showToast('Minst en packare måste finnas kvar i listan.', 'error');
      return;
    }
    const updated = packers.filter((p) => p.id !== packerToRemove.id);
    await persistPackersList(updated, `Tog bort ${packerToRemove.name}`);

    if (selectedPackerId === packerToRemove.id && updated.length > 0) {
      applySelectedPacker(updated[0]);
    }
  };

  const handleSaveEditedPin = async (packerId) => {
    if (!/^\d{4}$/.test(editingPinValue)) {
      showToast('PIN-koden måste vara exakt 4 siffror.', 'error');
      return;
    }
    const updated = packers.map((p) =>
      p.id === packerId ? { ...p, pinEnabled: true, pin: editingPinValue } : p
    );
    setEditingPinId(null);
    setEditingPinValue('');
    await persistPackersList(updated, 'PIN-kod uppdaterad');
  };

  const handleDisablePackerPin = async (packerId) => {
    const updated = packers.map((p) =>
      p.id === packerId ? { ...p, pinEnabled: false, pin: '' } : p
    );
    setEditingPinId(null);
    setEditingPinValue('');
    await persistPackersList(updated, 'PIN-kod borttagen för packaren');
  };

  // ============================================================================
  // 4. SAVE SINGLE ORDER UPDATE WITH COSMOS DB _etag CONFLICT PROTECTION
  // ============================================================================
  const saveOrderWithETag = async (updatedOrder) => {
    const previousOrders = orders;
    pendingWritesRef.current += 1;

    const payload = {
      ...updatedOrder,
      items: (updatedOrder.items || []).filter(Boolean).map(({ _key, done, ...rest }) => ({
        ...rest,
        line_uid: rest.line_uid || _key,
        picked: Boolean(rest.picked ?? done ?? false),
      })),
    };

    setOrders((prev) =>
      prev
        .filter((o) => o && typeof o === 'object')
        .map((o) => (String(o.id) === String(updatedOrder.id) ? updatedOrder : o))
    );

    try {
      const res = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (res.status === 409) {
        setOrders(previousOrders);
        showToast(
          `Konflikt: Order #${updatedOrder.order_number} har precis tagits eller ändrats av en annan packare!`,
          'error'
        );
        await fetchOrders(true);
        return null;
      }

      if (!res.ok) {
        throw new Error(`Kunde inte spara (${res.status})`);
      }

      const savedDoc = await res.json();
      if (!savedDoc || typeof savedDoc !== 'object' || (!savedDoc.id && !savedDoc.order_id)) {
        await fetchOrders(true);
        return updatedOrder;
      }

      const normalizedSaved = {
        ...savedDoc,
        id: String(savedDoc.id ?? savedDoc.order_id),
        assigned_to: savedDoc.assigned_to ?? savedDoc.claimedBy ?? '',
        customer_note: String(
          savedDoc.customer_note ||
            savedDoc.customer_message ||
            savedDoc.order_note ||
            savedDoc.note ||
            ''
        ).trim(),
        items: (savedDoc.items || [])
          .filter(Boolean)
          .map((it, idx) => ({
            ...it,
            _key: it.line_uid || it.id || `${savedDoc.id}_${it.sku || idx}_${idx}`,
            picked: Boolean(it.picked ?? it.done ?? false),
            actual_weight_kg: it.actual_weight_kg ?? null,
          })),
      };

      setOrders((prev) =>
        prev
          .filter((o) => o && typeof o === 'object')
          .map((o) => (String(o.id) === String(normalizedSaved.id) ? normalizedSaved : o))
      );
      setSyncError(null);
      setLastSyncTime(new Date());
      return normalizedSaved;
    } catch (err) {
      console.error('Cosmos save error:', err);
      setOrders(previousOrders);
      showToast(err.message || 'Fel vid sparande till databasen', 'error');
      return null;
    } finally {
      pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1);
    }
  };

  // ============================================================================
  // 5. ADDRESS UNLOCK & MANUAL WEIGHT / SPLIT ROW HANDLERS
  // ============================================================================
  const handleStartEditAddress = (order) => {
    setAddressDraft({
      shipping_address_1: order.shipping_address_1 || '',
      shipping_postcode: order.shipping_postcode || '',
      shipping_city: order.shipping_city || '',
      shipping_country: order.shipping_country || 'SE',
    });
    setIsEditingAddress(true);
  };

  const handleSaveAddress = async (order) => {
    const updated = {
      ...order,
      shipping_address_1: addressDraft.shipping_address_1.trim(),
      shipping_postcode: addressDraft.shipping_postcode.trim(),
      shipping_city: addressDraft.shipping_city.trim(),
      shipping_country: (addressDraft.shipping_country || 'SE').trim().toUpperCase(),
      address_modified_by: workerName.trim() || 'Packare 1',
      address_modified_at_utc: new Date().toISOString(),
    };

    const saved = await saveOrderWithETag(updated);
    if (saved) {
      setIsEditingAddress(false);
      showToast('Leveransadress uppdaterad', 'success');
    }
  };

  const handleOpenItemWeight = async (order, itemIndex) => {
    const targetItem = order.items[itemIndex];
    if (!targetItem) return;

    const qty = Number(targetItem.quantity_to_pack) || 1;

    if (qty > 1) {
      const splitUid = `${order.id}_split_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
      const remainingItem = {
        ...targetItem,
        quantity_to_pack: qty - 1,
      };
      const singleWeighedItem = {
        ...targetItem,
        _key: splitUid,
        line_uid: splitUid,
        quantity_to_pack: 1,
        requires_weight: true,
        actual_weight_kg: null,
        picked: false,
      };

      const nextItems = [...order.items];
      nextItems.splice(itemIndex, 1, remainingItem, singleWeighedItem);

      const updatedOrder = {
        ...order,
        items: nextItems,
        status: order.status === 'to_pack' ? 'packing' : order.status,
        assigned_to: order.assigned_to || workerName.trim() || 'Packare 1',
      };

      setActiveWeightKey(splitUid);
      setWeightDrafts((prev) => ({ ...prev, [splitUid]: '' }));
      await saveOrderWithETag(updatedOrder);
      showToast(`Delade ut 1x ${targetItem.product_name} för individuell vägning`, 'info');
    } else {
      setActiveWeightKey(targetItem._key);
      setWeightDrafts((prev) => ({
        ...prev,
        [targetItem._key]:
          targetItem.actual_weight_kg !== null && targetItem.actual_weight_kg !== undefined
            ? String(targetItem.actual_weight_kg)
            : '',
      }));
    }
  };

  const handleSaveItemWeight = async (order, itemIndex, itemKey) => {
    const rawStr = String(weightDrafts[itemKey] ?? '').trim().replace(',', '.');
    if (!rawStr) {
      const nextItems = order.items.map((it, idx) =>
        idx === itemIndex ? { ...it, actual_weight_kg: null, requires_weight: false } : it
      );
      setActiveWeightKey(null);
      await saveOrderWithETag({ ...order, items: nextItems });
      return;
    }

    const parsedWeight = parseFloat(rawStr);
    if (Number.isNaN(parsedWeight) || parsedWeight <= 0) {
      showToast('Ange en giltig vikt i kg (t.ex. 1.25)', 'error');
      return;
    }

    const roundedWeight = Math.round(parsedWeight * 1000) / 1000;
    const nextItems = order.items.map((it, idx) =>
      idx === itemIndex
        ? { ...it, actual_weight_kg: roundedWeight, requires_weight: true }
        : it
    );

    setActiveWeightKey(null);
    const saved = await saveOrderWithETag({
      ...order,
      items: nextItems,
      status: order.status === 'to_pack' ? 'packing' : order.status,
      assigned_to: order.assigned_to || workerName.trim() || 'Packare 1',
    });

    if (saved) {
      showToast(`Vikt sparad: ${roundedWeight} kg`, 'success');
    }
  };

  // ============================================================================
  // DERIVED COUNTS & FILTERED LISTS
  // ============================================================================
  const validOrders = useMemo(
    () => (Array.isArray(orders) ? orders : []).filter((o) => o && typeof o === 'object' && o.id),
    [orders]
  );

  const counts = useMemo(() => {
    return {
      to_pack: validOrders.filter((o) => o.status === 'to_pack').length,
      packing: validOrders.filter((o) => o.status === 'packing').length,
      done: validOrders.filter((o) => o.status === 'done').length,
      total: validOrders.length,
    };
  }, [validOrders]);

  const filteredOrders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return validOrders.filter((order) => {
      if (statusFilter !== 'all' && order.status !== statusFilter) return false;
      if (!q) return true;
      const matchOrderNum = String(order.order_number || '').toLowerCase().includes(q);
      const matchName = String(order.recipient_name || '').toLowerCase().includes(q);
      const matchCity = String(order.shipping_city || '').toLowerCase().includes(q);
      const matchWorker = String(order.assigned_to || '').toLowerCase().includes(q);
      const matchSku = (order.items || []).some(
        (it) =>
          it &&
          (String(it.sku || '').toLowerCase().includes(q) ||
            String(it.product_name || '').toLowerCase().includes(q))
      );
      return matchOrderNum || matchName || matchCity || matchWorker || matchSku;
    });
  }, [validOrders, statusFilter, searchQuery]);

  const activeOrder = useMemo(() => {
    if (!activeOrderId) return null;
    return validOrders.find((o) => String(o.id) === String(activeOrderId)) || null;
  }, [validOrders, activeOrderId]);

  const activePackerObj = useMemo(
    () => packers.find((p) => p.id === selectedPackerId) || packers[0] || DEFAULT_PACKERS[0],
    [packers, selectedPackerId]
  );

  // ============================================================================
  // ORDER ACTION HANDLERS
  // ============================================================================
  const handleClaimOrder = async (order) => {
    if (!order) return;
    const cleanWorker = workerName.trim() || 'Packare 1';

    if (order.status === 'done') {
      setActiveOrderId(String(order.id));
      setActiveTab('worker');
      return;
    }

    const updated = {
      ...order,
      status: 'packing',
      assigned_to: cleanWorker,
      started_at_utc: order.started_at_utc || new Date().toISOString(),
    };

    const saved = await saveOrderWithETag(updated);
    if (saved) {
      setActiveOrderId(String(order.id));
      setActiveTab('worker');
      setConfirmEarlyComplete(false);
      showToast(`Order #${order.order_number} tilldelad ${cleanWorker}`, 'info');
    }
  };

  const handleReleaseOrder = async (order) => {
    if (!order) return;
    const updated = {
      ...order,
      status: 'to_pack',
      assigned_to: null,
    };

    const saved = await saveOrderWithETag(updated);
    if (saved) {
      setActiveOrderId(null);
      setActiveTab('overview');
      showToast(`Order #${order.order_number} återförd till Att packa`, 'info');
    }
  };

  const handleToggleItemDone = async (order, itemIndex, targetPickedState) => {
    if (!order) return;
    const item = order.items[itemIndex];
    if (targetPickedState && item?.requires_weight && !item?.actual_weight_kg) {
      setActiveWeightKey(item._key);
      showToast('Fyll i vikten (kg) på raden innan du bockar av den', 'error');
      return;
    }

    const updatedItems = (order.items || []).map((it, idx) =>
      idx === itemIndex ? { ...it, picked: targetPickedState } : it
    );

    const updated = {
      ...order,
      items: updatedItems,
      status: order.status === 'to_pack' ? 'packing' : order.status,
      assigned_to: order.assigned_to || workerName.trim() || 'Packare 1',
    };

    await saveOrderWithETag(updated);
  };

  const handleCompleteOrder = async (order, forceAllDone = false) => {
    if (!order) return;
    const cleanWorker = workerName.trim() || order.assigned_to || 'Packare 1';

    const finalizedItems = forceAllDone
      ? (order.items || []).map((it) => ({ ...it, picked: true }))
      : order.items || [];

    const totalWeighedKg = finalizedItems.reduce(
      (sum, it) => sum + (Number(it.actual_weight_kg) || 0),
      0
    );

    const updated = {
      ...order,
      status: 'done',
      items: finalizedItems,
      total_weighed_kg: totalWeighedKg > 0 ? Math.round(totalWeighedKg * 1000) / 1000 : null,
      completed_by: cleanWorker,
      completed_at_utc: new Date().toISOString(),
    };

    const saved = await saveOrderWithETag(updated);
    if (saved) {
      setConfirmEarlyComplete(false);
      const printed = triggerLabelPrint(saved);
      showToast(
        printed
          ? `Order #${order.order_number} KLAR — skriver ut fraktsedel!`
          : `Order #${order.order_number} markerad som KLAR!`,
        'success'
      );

      const nextOrder = validOrders.find(
        (o) => String(o.id) !== String(order.id) && o.status === 'to_pack'
      );
      setActiveOrderId(null);
      if (!nextOrder) {
        setActiveTab('overview');
      }
    }
  };

  const handleReopenDoneOrder = async (order) => {
    if (!order) return;
    const cleanWorker = workerName.trim() || 'Packare 1';
    const updated = {
      ...order,
      status: 'packing',
      assigned_to: cleanWorker,
      completed_at_utc: null,
    };

    const saved = await saveOrderWithETag(updated);
    if (saved) {
      setActiveOrderId(String(order.id));
      setActiveTab('worker');
      showToast(`Order #${order.order_number} öppnad igen för kontroll`, 'info');
    }
  };

  const handleImportSilverQueue = async () => {
    setImportError('');
    if (!importJsonText.trim()) {
      setImportError('Klistra in JSON från warehouse.packing_queue först.');
      return;
    }

    try {
      const parsed = JSON.parse(importJsonText);
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      const groupedOrders = groupFlatQueueRowsToOrders(rows);

      if (groupedOrders.length === 0) {
        setImportError('Hittade inga giltiga rader med order_id.');
        return;
      }

      setBusyAction(true);
      const res = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(groupedOrders),
      });

      if (!res.ok) throw new Error(`Serverfel (${res.status})`);
      const inserted = await res.json();

      setShowImportModal(false);
      setImportJsonText('');
      await fetchOrders(true);
      showToast(`Importerade ${inserted.length} nya ordrar till Cosmos DB`, 'success');
    } catch (err) {
      setImportError(`Importfel: ${err.message}`);
    } finally {
      setBusyAction(false);
    }
  };

  // ============================================================================
  // SUB-COMPONENTS FOR CLARITY & SPEED
  // ============================================================================
  const renderOrderCard = (order) => {
    if (!order || typeof order !== 'object') return null;

    const totalQty = (order.items || []).reduce(
      (acc, it) => acc + (Number(it?.quantity_to_pack) || 1),
      0
    );
    const doneQty = (order.items || [])
      .filter((it) => it?.picked)
      .reduce((acc, it) => acc + (Number(it?.quantity_to_pack) || 1), 0);
    const isClaimedByOther =
      order.status === 'packing' &&
      order.assigned_to &&
      order.assigned_to.toLowerCase() !== workerName.trim().toLowerCase();
    const hasLabel = Boolean(order.label_url || order.label_base64);

    return (
      <div
        key={order.id}
        className={`bg-white rounded-xl border transition-colors p-4 flex flex-col justify-between gap-3 shadow-xs ${
          order.status === 'packing'
            ? 'border-indigo-300 ring-1 ring-indigo-100'
            : order.status === 'done'
            ? 'border-emerald-200 bg-emerald-50/20'
            : 'border-slate-200 hover:border-slate-300'
        }`}
      >
        <div>
          <div className="flex items-center justify-between gap-2 mb-2">
            <div className="flex items-center gap-2">
              <span className="text-lg font-extrabold tracking-tight text-slate-900">
                #{String(order.order_number || order.id).replace(/^#/, '')}
              </span>
              <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 bg-slate-100 px-2 py-0.5 rounded-md">
                <Clock className="w-3 h-3" />
                {formatShortTime(order.order_created_utc)}
              </span>
            </div>

            {order.status === 'to_pack' && (
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800 border border-amber-200">
                Att packa
              </span>
            )}
            {order.status === 'packing' && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-indigo-100 text-indigo-800 border border-indigo-200">
                <span className="w-1.5 h-1.5 rounded-full bg-indigo-600 animate-pulse" />
                {order.assigned_to || 'Pågår'}
              </span>
            )}
            {order.status === 'done' && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                <Check className="w-3 h-3" />
                Klar
              </span>
            )}
          </div>

          <div className="text-sm font-semibold text-slate-800">{order.recipient_name}</div>
          <div className="text-xs text-slate-500 flex items-center gap-1 mt-0.5">
            <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span>
              {order.shipping_postcode} {order.shipping_city} ({order.shipping_country})
            </span>
          </div>

          {order?.customer_note && (
            <div className="mt-2.5 p-2 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-1.5">
              <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span className="font-bold leading-snug">{order.customer_note}</span>
            </div>
          )}

          <div className="mt-3 pt-2.5 border-t border-slate-100 space-y-1">
            {(order.items || []).slice(0, 3).map((item) => (
              <div key={item._key} className="flex items-center justify-between text-xs gap-2">
                <span
                  className={`truncate ${
                    item.picked ? 'line-through text-slate-400' : 'text-slate-700 font-medium'
                  }`}
                >
                  {item.product_name}
                  {item.actual_weight_kg ? ` (${item.actual_weight_kg} kg)` : ''}
                </span>
                <span
                  className={`shrink-0 font-bold px-1.5 py-0.2 rounded ${
                    item.picked
                      ? 'bg-emerald-100 text-emerald-700'
                      : 'bg-slate-100 text-slate-800'
                  }`}
                >
                  {item.quantity_to_pack}x
                </span>
              </div>
            ))}
            {(order.items || []).length > 3 && (
              <div className="text-xs text-slate-400 font-medium">
                + {(order.items || []).length - 3} fler orderrader...
              </div>
            )}
          </div>
        </div>

        <div className="pt-2 flex items-center justify-between gap-2">
          <div className="text-xs font-semibold text-slate-500">
            {order.status === 'packing' ? (
              <span className="text-indigo-700">
                Plockat: {doneQty} / {totalQty} st
              </span>
            ) : (
              <span>
                {(order.items || []).length} rader ({totalQty} st)
              </span>
            )}
          </div>

          {order.status === 'to_pack' && (
            <button
              onClick={() => handleClaimOrder(order)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 active:bg-slate-950 text-white text-xs font-bold shadow-xs cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              Plocka order
            </button>
          )}

          {order.status === 'packing' && (
            <button
              onClick={() => handleClaimOrder(order)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold shadow-xs cursor-pointer ${
                isClaimedByOther
                  ? 'bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-300'
                  : 'bg-indigo-600 hover:bg-indigo-700 text-white'
              }`}
            >
              {isClaimedByOther ? 'Ta över / Öppna' : 'Fortsätt packa'}
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}

          {order.status === 'done' && (
            <div className="flex items-center gap-1.5">
              {hasLabel && (
                <button
                  onClick={() => triggerLabelPrint(order)}
                  title="Skriv ut DHL-fraktsedel igen"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer"
                >
                  <Printer className="w-3 h-3" />
                  Fraktsedel
                </button>
              )}
              <button
                onClick={() => handleReopenDoneOrder(order)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-slate-600 border border-slate-200 text-xs font-semibold cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                Öppna igen
              </button>
            </div>
          )}
        </div>
      </div>
    );
  };

  // ============================================================================
  // RENDER MAIN LAYOUT
  // ============================================================================
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col font-sans antialiased">
      {/* TOP BAR */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          {/* Brand & Cosmos Live Pill */}
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-slate-900 text-white flex items-center justify-center font-black text-sm tracking-tight shadow-xs">
              EC
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base sm:text-lg font-extrabold tracking-tight text-slate-900 leading-none">
                  Eldsberga Chark
                </h1>
                <span className="hidden sm:inline-block text-xs font-semibold text-slate-400">
                  | Packstation
                </span>
              </div>
              <div className="flex items-center gap-1.5 mt-1">
                {syncError ? (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-600">
                    <span className="w-2 h-2 rounded-full bg-red-500" />
                    {syncError}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                    Azure Cosmos Live ({validOrders.length} ordrar)
                    {lastSyncTime && (
                      <span className="text-slate-400 font-normal hidden md:inline">
                        • {lastSyncTime.toLocaleTimeString('sv-SE')}
                      </span>
                    )}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Primary Navigation Tabs: Översikt | Packa | Admin (packadmin only) */}
          <nav className="flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200">
            <button
              onClick={() => setActiveTab('overview')}
              className={`flex items-center gap-2 px-3 sm:px-4 py-2 rounded-lg text-sm font-bold transition-colors cursor-pointer ${
                activeTab === 'overview'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Layers className="w-4 h-4" />
              <span>Översikt</span>
              <span className="ml-0.5 px-1.5 py-0.2 text-xs rounded-md bg-slate-200/80 text-slate-800 font-extrabold">
                {counts.to_pack + counts.packing}
              </span>
            </button>

            <button
              onClick={() => setActiveTab('worker')}
              className={`flex items-center gap-2 px-3 sm:px-4 py-2 rounded-lg text-sm font-bold transition-colors cursor-pointer ${
                activeTab === 'worker'
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Package className="w-4 h-4" />
              <span>Packa</span>
              {activeOrder && (
                <span className="px-1.5 py-0.2 text-xs rounded-md bg-indigo-500 text-white font-extrabold">
                  #{String(activeOrder.order_number).replace(/^#/, '')}
                </span>
              )}
            </button>

            {isPackAdmin && (
              <button
                onClick={() => setActiveTab('admin')}
                className={`flex items-center gap-2 px-3 sm:px-4 py-2 rounded-lg text-sm font-bold transition-colors cursor-pointer ${
                  activeTab === 'admin'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Settings className="w-4 h-4" />
                <span>Admin</span>
              </button>
            )}
          </nav>

          {/* Right Controls: Active Packer Dropdown Selector & Queue Import */}
          <div className="flex items-center gap-2">
            <div className="relative" ref={dropdownRef}>
              <button
                type="button"
                onClick={() => setShowPackerDropdown((prev) => !prev)}
                title="Klicka för att byta aktiv packare"
                className="flex items-center gap-2 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg px-3 py-1.5 text-xs font-bold text-slate-800 cursor-pointer transition-colors"
              >
                <User className="w-4 h-4 text-indigo-600 shrink-0" />
                <span className="truncate max-w-[100px] sm:max-w-[130px]">{workerName}</span>
                {activePackerObj?.pinEnabled && (
                  <Lock className="w-3 h-3 text-slate-400 shrink-0" />
                )}
                <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              </button>

              {showPackerDropdown && (
                <div className="absolute right-0 mt-2 w-64 bg-white rounded-xl border border-slate-200 shadow-xl py-1.5 z-50">
                  <div className="px-3 py-1.5 text-[11px] font-extrabold uppercase tracking-wider text-slate-400 border-b border-slate-100">
                    Välj aktiv packare
                  </div>

                  <div className="max-h-64 overflow-y-auto py-1">
                    {packers.map((packer) => {
                      const isCurrent = packer.id === selectedPackerId;
                      return (
                        <button
                          key={packer.id}
                          type="button"
                          onClick={() => handleSelectPackerFromDropdown(packer)}
                          className={`w-full px-3.5 py-2.5 text-left text-sm flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                            isCurrent
                              ? 'bg-indigo-50 text-indigo-900 font-extrabold'
                              : 'text-slate-700 hover:bg-slate-50 font-semibold'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <User
                              className={`w-4 h-4 shrink-0 ${
                                isCurrent ? 'text-indigo-600' : 'text-slate-400'
                              }`}
                            />
                            <span className="truncate">{packer.name}</span>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {packer.pinEnabled && (
                              <span
                                title="Kräver 4-siffrig PIN-kod"
                                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold"
                              >
                                <Lock className="w-2.5 h-2.5" />
                                PIN
                              </span>
                            )}
                            {isCurrent && <Check className="w-4 h-4 text-indigo-600" />}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {isPackAdmin && (
                    <div className="border-t border-slate-100 pt-1 px-2">
                      <button
                        type="button"
                        onClick={() => {
                          setShowPackerDropdown(false);
                          setActiveTab('admin');
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold text-slate-600 hover:bg-slate-100 flex items-center gap-1.5 cursor-pointer"
                      >
                        <Settings className="w-3.5 h-3.5" />
                        Hantera packare i Admin...
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            <button
              onClick={() => setShowImportModal(true)}
              title="Importera JSON från warehouse.packing_queue"
              className="hidden md:inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Importera kö</span>
            </button>
          </div>
        </div>
      </header>

      {/* TOAST FEEDBACK BANNER */}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 flex items-center gap-2.5 px-4 py-3 rounded-xl shadow-lg border bg-white border-slate-200 text-sm font-bold text-slate-900">
          {toast.type === 'success' && <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />}
          {toast.type === 'info' && <Sparkles className="w-5 h-5 text-indigo-600 shrink-0" />}
          {toast.type === 'error' && <AlertCircle className="w-5 h-5 text-red-600 shrink-0" />}
          <span>{toast.message}</span>
        </div>
      )}

      {/* ========================================================================
          TAB 1: OVERVIEW (ALL ORDERS: TO PACK, PACKING, DONE)
      ======================================================================== */}
      {activeTab === 'overview' && (
        <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-6">
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => setStatusFilter('all')}
                className={`px-3.5 py-2 rounded-lg text-xs font-extrabold border transition-colors cursor-pointer ${
                  statusFilter === 'all'
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                Alla ordrar ({counts.total})
              </button>

              <button
                onClick={() => setStatusFilter('to_pack')}
                className={`px-3.5 py-2 rounded-lg text-xs font-extrabold border transition-colors cursor-pointer flex items-center gap-1.5 ${
                  statusFilter === 'to_pack'
                    ? 'bg-amber-500 text-white border-amber-500'
                    : 'bg-white text-amber-800 border-amber-200 hover:bg-amber-50'
                }`}
              >
                <span className="w-2 h-2 rounded-full bg-current" />
                Att packa ({counts.to_pack})
              </button>

              <button
                onClick={() => setStatusFilter('packing')}
                className={`px-3.5 py-2 rounded-lg text-xs font-extrabold border transition-colors cursor-pointer flex items-center gap-1.5 ${
                  statusFilter === 'packing'
                    ? 'bg-indigo-600 text-white border-indigo-600'
                    : 'bg-white text-indigo-800 border-indigo-200 hover:bg-indigo-50'
                }`}
              >
                <span className="w-2 h-2 rounded-full bg-current" />
                Packas nu ({counts.packing})
              </button>

              <button
                onClick={() => setStatusFilter('done')}
                className={`px-3.5 py-2 rounded-lg text-xs font-extrabold border transition-colors cursor-pointer flex items-center gap-1.5 ${
                  statusFilter === 'done'
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-white text-emerald-800 border-emerald-200 hover:bg-emerald-50'
                }`}
              >
                <span className="w-2 h-2 rounded-full bg-current" />
                Klara ({counts.done})
              </button>
            </div>

            <div className="relative w-full lg:w-80">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Sök ordernr, kund, SKU eller packare..."
                className="w-full pl-9 pr-8 py-2 bg-white border border-slate-200 rounded-lg text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-slate-400"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {loading ? (
            <div className="bg-white rounded-xl border border-slate-200 p-12 text-center text-slate-500 font-medium">
              Ansluter till Azure Cosmos DB...
            </div>
          ) : statusFilter === 'all' ? (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-start">
              {/* Column 1: TO PACK */}
              <section className="bg-slate-100/80 rounded-2xl p-3.5 border border-slate-200/80">
                <div className="flex items-center justify-between px-1 mb-3">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-amber-500" />
                    <h2 className="text-sm font-extrabold uppercase tracking-wider text-slate-800">
                      Att packa
                    </h2>
                  </div>
                  <span className="px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-amber-100 text-amber-900">
                    {filteredOrders.filter((o) => o.status === 'to_pack').length}
                  </span>
                </div>
                <div className="space-y-3">
                  {filteredOrders
                    .filter((o) => o.status === 'to_pack')
                    .map((order) => renderOrderCard(order))}
                  {filteredOrders.filter((o) => o.status === 'to_pack').length === 0 && (
                    <div className="bg-white/70 rounded-xl border border-dashed border-slate-300 p-8 text-center text-xs font-semibold text-slate-400">
                      Inga ordrar väntar på att packas
                    </div>
                  )}
                </div>
              </section>

              {/* Column 2: PACKING */}
              <section className="bg-indigo-50/50 rounded-2xl p-3.5 border border-indigo-200/70">
                <div className="flex items-center justify-between px-1 mb-3">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-indigo-600 animate-pulse" />
                    <h2 className="text-sm font-extrabold uppercase tracking-wider text-indigo-950">
                      Packas nu
                    </h2>
                  </div>
                  <span className="px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-indigo-100 text-indigo-900">
                    {filteredOrders.filter((o) => o.status === 'packing').length}
                  </span>
                </div>
                <div className="space-y-3">
                  {filteredOrders
                    .filter((o) => o.status === 'packing')
                    .map((order) => renderOrderCard(order))}
                  {filteredOrders.filter((o) => o.status === 'packing').length === 0 && (
                    <div className="bg-white/70 rounded-xl border border-dashed border-indigo-200 p-8 text-center text-xs font-semibold text-indigo-400">
                      Ingen order packas just nu
                    </div>
                  )}
                </div>
              </section>

              {/* Column 3: DONE */}
              <section className="bg-emerald-50/40 rounded-2xl p-3.5 border border-emerald-200/70">
                <div className="flex items-center justify-between px-1 mb-3">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-emerald-600" />
                    <h2 className="text-sm font-extrabold uppercase tracking-wider text-emerald-950">
                      Klara / Packade
                    </h2>
                  </div>
                  <span className="px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-emerald-100 text-emerald-900">
                    {filteredOrders.filter((o) => o.status === 'done').length}
                  </span>
                </div>
                <div className="space-y-3">
                  {filteredOrders
                    .filter((o) => o.status === 'done')
                    .map((order) => renderOrderCard(order))}
                  {filteredOrders.filter((o) => o.status === 'done').length === 0 && (
                    <div className="bg-white/70 rounded-xl border border-dashed border-emerald-200 p-8 text-center text-xs font-semibold text-emerald-600/60">
                      Inga klarmarkerade ordrar ännu
                    </div>
                  )}
                </div>
              </section>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredOrders.map((order) => renderOrderCard(order))}
              {filteredOrders.length === 0 && (
                <div className="col-span-full bg-white rounded-xl border border-slate-200 p-10 text-center text-sm font-semibold text-slate-400">
                  Inga ordrar matchar ditt filter.
                </div>
              )}
            </div>
          )}
        </main>
      )}

      {/* ========================================================================
          TAB 2: WORKER (ACTIVE PACKING STATION)
      ======================================================================== */}
      {activeTab === 'worker' && (
        <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6">
          {!activeOrder ? (
            <div className="max-w-3xl mx-auto">
              <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs">
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <h2 className="text-lg font-extrabold text-slate-900">
                      Välj nästa order att packa
                    </h2>
                    <p className="text-sm text-slate-500">
                      Sorterat med äldsta order först. Klicka för att låsa ordern till{' '}
                      <span className="font-bold text-slate-800">{workerName}</span>.
                    </p>
                  </div>
                  <button
                    onClick={() => setActiveTab('overview')}
                    className="text-xs font-bold text-slate-600 hover:text-slate-900 px-3 py-2 rounded-lg border border-slate-200 cursor-pointer"
                  >
                    Till översikt
                  </button>
                </div>

                {validOrders.filter((o) => o.status === 'packing').length > 0 && (
                  <div className="mb-6">
                    <div className="text-xs font-extrabold uppercase tracking-wider text-indigo-700 mb-2">
                      Pågående packning
                    </div>
                    <div className="space-y-2">
                      {validOrders
                        .filter((o) => o.status === 'packing')
                        .map((ord) => (
                          <button
                            key={ord.id}
                            onClick={() => handleClaimOrder(ord)}
                            className="w-full text-left p-4 rounded-xl border border-indigo-200 bg-indigo-50/60 hover:bg-indigo-100/70 flex items-center justify-between gap-3 cursor-pointer"
                          >
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="font-extrabold text-slate-900">
                                  #{String(ord.order_number).replace(/^#/, '')}
                                </span>
                                <span className="text-xs font-bold px-2 py-0.5 rounded bg-indigo-600 text-white">
                                  Packas av {ord.assigned_to || 'Okänd'}
                                </span>
                              </div>
                              <div className="text-xs text-slate-600 mt-0.5">
                                {ord.recipient_name} • {ord.shipping_city} •{' '}
                                {(ord.items || []).length} artiklar
                              </div>
                            </div>
                            <span className="inline-flex items-center gap-1 text-xs font-extrabold text-indigo-700">
                              Öppna <ArrowRight className="w-4 h-4" />
                            </span>
                          </button>
                        ))}
                    </div>
                  </div>
                )}

                <div className="text-xs font-extrabold uppercase tracking-wider text-slate-500 mb-2">
                  Väntar i kö ({counts.to_pack})
                </div>
                <div className="space-y-2.5">
                  {validOrders
                    .filter((o) => o.status === 'to_pack')
                    .map((ord, idx) => {
                      const totalUnits = (ord.items || []).reduce(
                        (sum, it) => sum + (Number(it?.quantity_to_pack) || 1),
                        0
                      );
                      return (
                        <button
                          key={ord.id}
                          onClick={() => handleClaimOrder(ord)}
                          className={`w-full text-left p-4 rounded-xl border transition-colors flex items-center justify-between gap-4 cursor-pointer ${
                            idx === 0
                              ? 'border-amber-300 bg-amber-50/40 hover:bg-amber-50'
                              : 'border-slate-200 bg-white hover:bg-slate-50'
                          }`}
                        >
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="text-base font-extrabold text-slate-900">
                                #{String(ord.order_number).replace(/^#/, '')}
                              </span>
                              {idx === 0 && (
                                <span className="text-[11px] font-extrabold px-2 py-0.5 rounded bg-amber-500 text-white">
                                  NÄSTA I TUR
                                </span>
                              )}
                              <span className="text-xs text-slate-500">
                                {formatShortDate(ord.order_created_utc)}{' '}
                                {formatShortTime(ord.order_created_utc)}
                              </span>
                            </div>
                            <div className="text-sm font-medium text-slate-700 mt-0.5">
                              {ord.recipient_name} — {ord.shipping_postcode} {ord.shipping_city}
                            </div>
                            {ord?.customer_note && (
                              <div className="text-xs font-bold text-amber-800 mt-1 flex items-center gap-1">
                                <AlertCircle className="w-3.5 h-3.5 text-amber-600" />
                                {ord.customer_note}
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-3 shrink-0">
                            <span className="text-xs font-bold text-slate-600 bg-slate-100 px-2.5 py-1 rounded-lg">
                              {totalUnits} st
                            </span>
                            <span className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-extrabold">
                              <Play className="w-3.5 h-3.5 fill-current" />
                              Starta
                            </span>
                          </div>
                        </button>
                      );
                    })}

                  {counts.to_pack === 0 && (
                    <div className="p-8 text-center rounded-xl border border-dashed border-slate-200 text-sm font-semibold text-slate-500">
                      Alla ordrar i kön är plockade!
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : (
            (() => {
              const itemsWithIndex = (activeOrder.items || []).map((it, idx) => ({
                ...it,
                originalIndex: idx,
              }));
              const toHandleItems = itemsWithIndex.filter((it) => !it.picked);
              const doneItems = itemsWithIndex.filter((it) => it.picked);
              const totalCount = itemsWithIndex.length;
              const doneCount = doneItems.length;
              const allItemsDone = totalCount > 0 && toHandleItems.length === 0;
              const progressPct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;

              return (
                <div className="space-y-5">
                  <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs">
                    <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                      <div className="space-y-2 flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <button
                            onClick={() => setActiveOrderId(null)}
                            className="inline-flex items-center gap-1 text-xs font-bold text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 px-2.5 py-1.5 rounded-lg cursor-pointer"
                          >
                            <ArrowLeft className="w-3.5 h-3.5" />
                            Byt order
                          </button>

                          <h2 className="text-2xl font-black tracking-tight text-slate-900">
                            Order #{String(activeOrder.order_number).replace(/^#/, '')}
                          </h2>

                          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold bg-indigo-100 text-indigo-900">
                            <User className="w-3.5 h-3.5" />
                            Packas av: {activeOrder.assigned_to || workerName}
                          </span>
                        </div>

                        {/* Recipient + Address Row with Unlock Button */}
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-slate-700 pt-1">
                          <span className="font-bold text-slate-900">
                            {activeOrder.recipient_name}
                          </span>

                          {!isEditingAddress ? (
                            <div className="inline-flex flex-wrap items-center gap-2 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1">
                              <MapPin className="w-4 h-4 text-slate-400 shrink-0" />
                              <span className="text-slate-700 font-medium">
                                {activeOrder.shipping_address_1}, {activeOrder.shipping_postcode}{' '}
                                {activeOrder.shipping_city} ({activeOrder.shipping_country})
                              </span>
                              <button
                                type="button"
                                onClick={() => handleStartEditAddress(activeOrder)}
                                title="Lås upp och ändra leveransadress"
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white hover:bg-amber-50 border border-slate-300 hover:border-amber-400 text-xs font-bold text-slate-700 hover:text-amber-900 transition-colors cursor-pointer"
                              >
                                <Unlock className="w-3 h-3" />
                                <span>Lås upp</span>
                              </button>
                            </div>
                          ) : (
                            <div className="flex flex-wrap items-center gap-2 bg-amber-50/80 border border-amber-300 rounded-xl p-2 w-full lg:w-auto">
                              <MapPin className="w-4 h-4 text-amber-600 shrink-0" />
                              <input
                                type="text"
                                value={addressDraft.shipping_address_1}
                                onChange={(e) =>
                                  setAddressDraft((d) => ({
                                    ...d,
                                    shipping_address_1: e.target.value,
                                  }))
                                }
                                placeholder="Gatuadress"
                                className="px-2.5 py-1 rounded-lg border border-amber-300 bg-white text-xs font-semibold text-slate-900 w-48 focus:outline-none focus:border-indigo-500"
                              />
                              <input
                                type="text"
                                value={addressDraft.shipping_postcode}
                                onChange={(e) =>
                                  setAddressDraft((d) => ({
                                    ...d,
                                    shipping_postcode: e.target.value,
                                  }))
                                }
                                placeholder="Postnr"
                                className="px-2.5 py-1 rounded-lg border border-amber-300 bg-white text-xs font-semibold text-slate-900 w-24 focus:outline-none focus:border-indigo-500"
                              />
                              <input
                                type="text"
                                value={addressDraft.shipping_city}
                                onChange={(e) =>
                                  setAddressDraft((d) => ({
                                    ...d,
                                    shipping_city: e.target.value,
                                  }))
                                }
                                placeholder="Ort"
                                className="px-2.5 py-1 rounded-lg border border-amber-300 bg-white text-xs font-semibold text-slate-900 w-32 focus:outline-none focus:border-indigo-500"
                              />
                              <input
                                type="text"
                                maxLength={2}
                                value={addressDraft.shipping_country}
                                onChange={(e) =>
                                  setAddressDraft((d) => ({
                                    ...d,
                                    shipping_country: e.target.value.toUpperCase(),
                                  }))
                                }
                                placeholder="Land"
                                className="px-2 py-1 rounded-lg border border-amber-300 bg-white text-xs font-bold text-slate-900 w-12 text-center uppercase focus:outline-none focus:border-indigo-500"
                              />
                              <button
                                type="button"
                                onClick={() => handleSaveAddress(activeOrder)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold cursor-pointer"
                              >
                                <Check className="w-3.5 h-3.5" />
                                Spara
                              </button>
                              <button
                                type="button"
                                onClick={() => setIsEditingAddress(false)}
                                className="px-2 py-1 rounded-lg bg-white border border-slate-300 text-xs font-bold text-slate-600 hover:bg-slate-50 cursor-pointer"
                              >
                                Avbryt
                              </button>
                            </div>
                          )}

                          {activeOrder.recipient_phone && (
                            <span className="inline-flex items-center gap-1 text-slate-600">
                              <Phone className="w-4 h-4 text-slate-400" />
                              {activeOrder.recipient_phone}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                        {activeOrder.status !== 'done' && (
                          <button
                            onClick={() => handleReleaseOrder(activeOrder)}
                            className="px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-600 cursor-pointer"
                          >
                            Släpp order (tillbaka till kö)
                          </button>
                        )}

                        <button
                          onClick={() => {
                            if (allItemsDone) {
                              handleCompleteOrder(activeOrder, false);
                            } else {
                              setConfirmEarlyComplete(true);
                            }
                          }}
                          className={`inline-flex items-center gap-2 px-6 py-3 rounded-xl text-sm font-extrabold shadow-sm transition-colors cursor-pointer ${
                            allItemsDone
                              ? 'bg-emerald-600 hover:bg-emerald-700 text-white ring-2 ring-emerald-300'
                              : 'bg-slate-200 hover:bg-slate-300 text-slate-700'
                          }`}
                        >
                          <CheckCircle2 className="w-5 h-5" />
                          <span>Order klar</span>
                        </button>
                      </div>
                    </div>

                    {/* Prominent Bold Customer Note Callout Banner */}
                    {activeOrder?.customer_note && (
                      <div className="mt-4 p-4 rounded-xl bg-amber-100 border-2 border-amber-500 text-amber-950 flex items-start gap-3 shadow-xs">
                        <AlertCircle className="w-6 h-6 text-amber-700 shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <div className="text-xs font-black uppercase tracking-wider text-amber-800">
                            Kundnotering / Meddelande från kund:
                          </div>
                          <div className="text-base font-extrabold text-slate-950 leading-snug mt-0.5 whitespace-pre-line">
                            {activeOrder.customer_note}
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="mt-4 pt-3 border-t border-slate-100">
                      <div className="flex items-center justify-between text-xs font-extrabold mb-1.5">
                        <span className="text-slate-600">
                          Plockstatus: {doneCount} av {totalCount} orderrader klara
                        </span>
                        <span className={allItemsDone ? 'text-emerald-600' : 'text-indigo-600'}>
                          {progressPct}%
                        </span>
                      </div>
                      <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className={`h-full transition-all duration-150 ${
                            allItemsDone ? 'bg-emerald-500' : 'bg-indigo-600'
                          }`}
                          style={{ width: `${progressPct}%` }}
                        />
                      </div>
                    </div>
                  </div>

                  {confirmEarlyComplete && !allItemsDone && (
                    <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 text-sm text-amber-950">
                        <AlertCircle className="w-5 h-5 text-amber-600 shrink-0" />
                        <span>
                          Det finns fortfarande{' '}
                          <strong>{toHandleItems.length} oplockade rader</strong> i &quot;Att
                          plocka&quot;. Vill du markera hela ordern som klar ändå?
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          onClick={() => setConfirmEarlyComplete(false)}
                          className="px-3.5 py-2 rounded-lg bg-white border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer"
                        >
                          Avbryt
                        </button>
                        <button
                          onClick={() => handleCompleteOrder(activeOrder, true)}
                          className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-xs font-extrabold text-white cursor-pointer"
                        >
                          Ja, klarmarkera alla
                        </button>
                      </div>
                    </div>
                  )}

                  {/* TWO-COLUMN PICKING WORKSPACE */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
                    {/* LEFT LIST: ATT PLOCKA */}
                    <section className="bg-white rounded-2xl border-2 border-slate-200 p-4 sm:p-5 shadow-xs">
                      <div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-100">
                        <div className="flex items-center gap-2">
                          <ClipboardList className="w-5 h-5 text-amber-600" />
                          <h3 className="text-base font-extrabold text-slate-900">Att plocka</h3>
                        </div>
                        <span className="px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-amber-100 text-amber-900">
                          {toHandleItems.length} kvar
                        </span>
                      </div>

                      {toHandleItems.length === 0 ? (
                        <div className="py-12 px-4 text-center rounded-xl bg-emerald-50/60 border border-dashed border-emerald-300">
                          <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto mb-2" />
                          <div className="text-base font-extrabold text-emerald-950">
                            Alla artiklar är plockade!
                          </div>
                          <p className="text-xs text-emerald-700 mt-1 mb-4">
                            Klicka på <strong>Order klar</strong> för att skicka ordern till Klara.
                          </p>
                          <button
                            onClick={() => handleCompleteOrder(activeOrder, false)}
                            className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-extrabold shadow-sm cursor-pointer"
                          >
                            <CheckCircle2 className="w-5 h-5" />
                            Order klar
                          </button>
                        </div>
                      ) : (
                        <div className="space-y-2.5">
                          {toHandleItems.map((item) => {
                            const isEditingThisWeight = activeWeightKey === item._key;
                            const hasSavedWeight =
                              item.actual_weight_kg !== null &&
                              item.actual_weight_kg !== undefined;
                            const isMultiQty = (Number(item.quantity_to_pack) || 1) > 1;

                            return (
                              <div
                                key={item._key}
                                className={`rounded-xl border-2 transition-colors ${
                                  item.requires_weight && !hasSavedWeight
                                    ? 'border-amber-400 bg-amber-50/30'
                                    : 'border-slate-200 bg-white hover:border-emerald-400'
                                }`}
                              >
                                <div className="p-3.5 sm:p-4 flex items-center justify-between gap-3">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleToggleItemDone(activeOrder, item.originalIndex, true)
                                    }
                                    className="flex-1 text-left flex items-center gap-3.5 min-w-0 group cursor-pointer"
                                  >
                                    <div className="w-14 h-14 rounded-xl bg-slate-900 group-hover:bg-emerald-600 text-white flex flex-col items-center justify-center shrink-0 transition-colors">
                                      <span className="text-xl font-black leading-none">
                                        {item.quantity_to_pack}x
                                      </span>
                                      <span className="text-[10px] font-bold uppercase opacity-75 mt-0.5">
                                        antal
                                      </span>
                                    </div>

                                    <div className="min-w-0">
                                      <div className="flex flex-wrap items-center gap-2">
                                        <span className="text-xs font-mono font-bold text-slate-500">
                                          Art.nr: {item.sku}
                                        </span>
                                        {hasSavedWeight && (
                                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-100 text-indigo-900 text-xs font-extrabold">
                                            <Scale className="w-3 h-3" />
                                            {item.actual_weight_kg} kg
                                          </span>
                                        )}
                                      </div>
                                      <div className="text-base font-extrabold text-slate-900 leading-snug mt-0.5">
                                        {item.product_name}
                                      </div>
                                    </div>
                                  </button>

                                  <div className="shrink-0 flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleOpenItemWeight(activeOrder, item.originalIndex);
                                      }}
                                      title={
                                        isMultiQty
                                          ? 'Dela ut 1 st på ny rad och ange individuell vikt'
                                          : 'Ange eller ändra vikt (kg)'
                                      }
                                      className={`inline-flex items-center gap-1 px-2.5 py-2 rounded-lg border text-xs font-bold transition-colors cursor-pointer ${
                                        hasSavedWeight
                                          ? 'border-indigo-200 bg-indigo-50 text-indigo-800 hover:bg-indigo-100'
                                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-amber-50 hover:border-amber-300 hover:text-amber-900'
                                      }`}
                                    >
                                      {isMultiQty ? (
                                        <Split className="w-3.5 h-3.5" />
                                      ) : (
                                        <Scale className="w-3.5 h-3.5" />
                                      )}
                                      <span className="hidden sm:inline">
                                        {isMultiQty
                                          ? 'Väg 1 st'
                                          : hasSavedWeight
                                          ? 'Ändra vikt'
                                          : 'Ange vikt'}
                                      </span>
                                    </button>

                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleToggleItemDone(activeOrder, item.originalIndex, true)
                                      }
                                      title="Markera som plockad"
                                      className="w-10 h-10 rounded-xl border border-slate-200 hover:border-emerald-500 hover:bg-emerald-600 text-slate-500 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
                                    >
                                      <Check className="w-5 h-5" />
                                    </button>
                                  </div>
                                </div>

                                {isEditingThisWeight && (
                                  <div className="px-4 pb-3.5 pt-2 border-t border-amber-200/80 bg-amber-50/70 rounded-b-xl flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex items-center gap-2">
                                      <Scale className="w-4 h-4 text-amber-700 shrink-0" />
                                      <span className="text-xs font-extrabold text-amber-950">
                                        Vikt (kg):
                                      </span>
                                      <input
                                        type="text"
                                        inputMode="decimal"
                                        autoFocus
                                        value={weightDrafts[item._key] ?? ''}
                                        onChange={(e) =>
                                          setWeightDrafts((prev) => ({
                                            ...prev,
                                            [item._key]: e.target.value,
                                          }))
                                        }
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') {
                                            e.preventDefault();
                                            handleSaveItemWeight(
                                              activeOrder,
                                              item.originalIndex,
                                              item._key
                                            );
                                          } else if (e.key === 'Escape') {
                                            setActiveWeightKey(null);
                                          }
                                        }}
                                        placeholder="t.ex. 1.25"
                                        className="w-28 px-2.5 py-1.5 rounded-lg border-2 border-amber-400 bg-white font-mono text-sm font-extrabold text-slate-900 focus:border-indigo-600 outline-none"
                                      />
                                      <span className="text-xs font-bold text-slate-500">kg</span>
                                    </div>

                                    <div className="flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleSaveItemWeight(
                                            activeOrder,
                                            item.originalIndex,
                                            item._key
                                          )
                                        }
                                        className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold cursor-pointer"
                                      >
                                        Spara vikt
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setActiveWeightKey(null)}
                                        className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-bold text-slate-600 hover:bg-slate-50 cursor-pointer"
                                      >
                                        Stäng
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </section>

                    {/* RIGHT LIST: PLOCKADE */}
                    <section className="bg-white rounded-2xl border-2 border-emerald-200/80 p-4 sm:p-5 shadow-xs">
                      <div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-100">
                        <div className="flex items-center gap-2">
                          <ShieldCheck className="w-5 h-5 text-emerald-600" />
                          <h3 className="text-base font-extrabold text-slate-900">Plockade</h3>
                        </div>
                        <span className="px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-emerald-100 text-emerald-900">
                          {doneItems.length} klara
                        </span>
                      </div>

                      {doneItems.length === 0 ? (
                        <div className="py-12 px-4 text-center rounded-xl bg-slate-50 border border-dashed border-slate-200 text-xs font-semibold text-slate-400">
                          Klicka på en vara till vänster när du lagt den i lådan
                        </div>
                      ) : (
                        <div className="space-y-2.5">
                          {doneItems.map((item) => (
                            <div
                              key={item._key}
                              onClick={() =>
                                handleToggleItemDone(activeOrder, item.originalIndex, false)
                              }
                              role="button"
                              tabIndex={0}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  handleToggleItemDone(activeOrder, item.originalIndex, false);
                                }
                              }}
                              title="Klicka för att flytta tillbaka till Att plocka"
                              className="w-full p-3.5 rounded-xl border border-emerald-200 bg-emerald-50/50 hover:bg-amber-50/70 hover:border-amber-300 transition-colors flex items-center justify-between gap-3 group cursor-pointer"
                            >
                              <div className="flex items-center gap-3 min-w-0">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleToggleItemDone(activeOrder, item.originalIndex, false);
                                  }}
                                  title="Flytta tillbaka till Att plocka"
                                  className="w-10 h-10 rounded-xl bg-white border border-slate-200 group-hover:border-amber-400 group-hover:bg-amber-500 group-hover:text-white text-slate-600 flex items-center justify-center shrink-0 shadow-2xs transition-colors cursor-pointer"
                                >
                                  <ArrowLeft className="w-5 h-5" />
                                </button>

                                <div className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-sm font-black shrink-0">
                                  {item.quantity_to_pack}x
                                </div>

                                <div className="min-w-0">
                                  <div className="flex items-center gap-2">
                                    <span className="text-[11px] font-mono font-bold text-emerald-800/70">
                                      {item.sku}
                                    </span>
                                    {item.actual_weight_kg !== null &&
                                      item.actual_weight_kg !== undefined && (
                                        <span className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-indigo-100 text-indigo-900 text-[11px] font-extrabold">
                                          <Scale className="w-3 h-3" />
                                          {item.actual_weight_kg} kg
                                        </span>
                                      )}
                                  </div>
                                  <div className="text-sm font-bold text-slate-800 truncate">
                                    {item.product_name}
                                  </div>
                                </div>
                              </div>

                              <span className="text-xs font-bold text-emerald-700 group-hover:text-amber-800 shrink-0">
                                Ångra
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  </div>
                </div>
              );
            })()
          )}
        </main>
      )}

      {/* ========================================================================
          TAB 3: ADMIN (MANAGE PACKERS & OPTIONAL 4-DIGIT PIN CODES)
      ======================================================================== */}
      {isPackAdmin && activeTab === 'admin' && (
        <main className="flex-1 max-w-3xl w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
          <section className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs">
            <div className="mb-4">
              <h2 className="text-lg font-extrabold text-slate-900">Administrera packare</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Lägg till eller ta bort packare som visas i väljaren uppe till höger på alla
                datorer. Aktivera en valfri 4-siffrig PIN-kod om packaren ska verifiera sig vid
                byte.
              </p>
            </div>

            <form onSubmit={handleAddPacker} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-extrabold text-slate-700 mb-1">
                    Namn på packare
                  </label>
                  <input
                    type="text"
                    value={newPackerName}
                    onChange={(e) => setNewPackerName(e.target.value)}
                    placeholder="t.ex. Marcus, Sara, Packare 2"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm font-semibold text-slate-900 focus:outline-none focus:border-indigo-500"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-extrabold text-slate-700">
                      4-siffrig PIN-kod (valfritt)
                    </label>
                    <label className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={newPackerPinEnabled}
                        onChange={(e) => {
                          setNewPackerPinEnabled(e.target.checked);
                          if (!e.target.checked) setNewPackerPin('');
                        }}
                        className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      Kräv PIN
                    </label>
                  </div>

                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    disabled={!newPackerPinEnabled}
                    value={newPackerPin}
                    onChange={(e) =>
                      setNewPackerPin(e.target.value.replace(/\D/g, '').slice(0, 4))
                    }
                    placeholder={newPackerPinEnabled ? '•••• (4 siffror)' : 'Ingen PIN aktiverad'}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm font-mono font-bold tracking-widest text-slate-900 disabled:bg-slate-100 disabled:text-slate-400 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              {adminFormError && (
                <div className="text-xs font-bold text-red-600 flex items-center gap-1.5">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{adminFormError}</span>
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingPackers}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-extrabold shadow-xs cursor-pointer disabled:opacity-50"
                >
                  <Plus className="w-4 h-4" />
                  <span>{savingPackers ? 'Sparar...' : 'Lägg till packare'}</span>
                </button>
              </div>
            </form>
          </section>

          <section className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-extrabold text-slate-900">
                Registrerade packare ({packers.length})
              </h3>
              <span className="text-xs font-semibold text-slate-400">
                Synkas automatiskt till alla stationer
              </span>
            </div>

            <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
              {packers.map((packer) => {
                const isSelected = packer.id === selectedPackerId;
                const isEditingThisPin = editingPinId === packer.id;

                return (
                  <div
                    key={packer.id}
                    className="p-4 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3">
                      <div
                        className={`w-9 h-9 rounded-lg flex items-center justify-center font-extrabold text-xs ${
                          isSelected
                            ? 'bg-indigo-600 text-white'
                            : 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        <User className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-extrabold text-slate-900">
                            {packer.name}
                          </span>
                          {isSelected && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-indigo-100 text-indigo-800">
                              Aktiv på denna dator
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5 flex items-center gap-1.5">
                          {packer.pinEnabled ? (
                            <span className="inline-flex items-center gap-1 text-amber-700 font-semibold">
                              <Lock className="w-3 h-3" />
                              PIN-kod aktiverad (••••)
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-slate-400">
                              <Unlock className="w-3 h-3" />
                              Ingen PIN-kod
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {isEditingThisPin ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="password"
                            inputMode="numeric"
                            maxLength={4}
                            value={editingPinValue}
                            onChange={(e) =>
                              setEditingPinValue(e.target.value.replace(/\D/g, '').slice(0, 4))
                            }
                            placeholder="4 siffror"
                            autoFocus
                            className="w-24 px-2.5 py-1.5 rounded-lg border border-indigo-400 font-mono text-xs font-bold tracking-widest text-slate-900 outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => handleSaveEditedPin(packer.id)}
                            className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                          >
                            Spara
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingPinId(null);
                              setEditingPinValue('');
                            }}
                            className="px-2 py-1.5 rounded-lg border border-slate-200 text-xs font-bold text-slate-600 cursor-pointer"
                          >
                            Avbryt
                          </button>
                        </div>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingPinId(packer.id);
                              setEditingPinValue('');
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-bold text-slate-700 cursor-pointer"
                          >
                            <KeyRound className="w-3.5 h-3.5 text-slate-500" />
                            <span>{packer.pinEnabled ? 'Byt PIN' : 'Lägg till PIN'}</span>
                          </button>

                          {packer.pinEnabled && (
                            <button
                              type="button"
                              onClick={() => handleDisablePackerPin(packer.id)}
                              className="px-2.5 py-1.5 rounded-lg border border-amber-200 bg-amber-50 hover:bg-amber-100 text-xs font-bold text-amber-800 cursor-pointer"
                            >
                              Ta bort PIN
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => handleRemovePacker(packer)}
                            disabled={packers.length <= 1}
                            title={
                              packers.length <= 1
                                ? 'Minst en packare måste finnas kvar'
                                : `Ta bort ${packer.name}`
                            }
                            className="p-1.5 rounded-lg border border-slate-200 hover:bg-red-50 hover:border-red-200 text-slate-500 hover:text-red-600 disabled:opacity-30 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </main>
      )}

      {/* ========================================================================
          MODAL: 4-DIGIT PIN VERIFICATION ON PACKER SWITCH
      ======================================================================== */}
      {pinChallengePacker && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-sm w-full p-6 shadow-xl">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-amber-100 text-amber-800 flex items-center justify-center">
                  <Lock className="w-4 h-4" />
                </div>
                <h3 className="text-base font-extrabold text-slate-900">Ange PIN-kod</h3>
              </div>
              <button
                type="button"
                onClick={handleCancelPinChallenge}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-slate-600 mb-4 leading-relaxed">
              Skriv in den 4-siffriga PIN-koden för{' '}
              <strong className="text-slate-900">{pinChallengePacker.name}</strong> för att byta
              aktiv packare.
            </p>

            <form onSubmit={handleVerifyPinSubmit} className="space-y-4">
              <input
                ref={pinInputRef}
                type="password"
                inputMode="numeric"
                maxLength={4}
                value={pinInput}
                onChange={(e) => {
                  setPinInput(e.target.value.replace(/\D/g, '').slice(0, 4));
                  if (pinError) setPinError('');
                }}
                placeholder="••••"
                className="w-full text-center text-2xl font-mono font-black tracking-[0.5em] py-3 rounded-xl border-2 border-slate-300 focus:border-indigo-600 outline-none text-slate-900"
              />

              {pinError && (
                <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs font-bold text-red-700 flex items-start gap-1.5">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{pinError}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleCancelPinChallenge}
                  className="px-4 py-2 rounded-lg border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Avbryt
                </button>
                <button
                  type="submit"
                  disabled={pinInput.length !== 4}
                  className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-extrabold cursor-pointer disabled:opacity-40"
                >
                  Bekräfta PIN
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================
          MODAL: IMPORT JSON FROM warehouse.packing_queue
      ======================================================================== */}
      {showImportModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-xl w-full p-6 shadow-xl">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg font-extrabold text-slate-900">
                Importera ordrar från warehouse.packing_queue
              </h3>
              <button
                onClick={() => setShowImportModal(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-600 mb-3 leading-relaxed">
              Klistra in en JSON-array med rader från{' '}
              <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">
                warehouse.packing_queue
              </code>
              . Raderna grupperas automatiskt per order och laddas upp till Azure Cosmos DB.
            </p>
            <textarea
              rows={7}
              value={importJsonText}
              onChange={(e) => setImportJsonText(e.target.value)}
              placeholder='[{"order_id": 10501, "order_number": "10501", "recipient_name": "Erik Svensson", "shipping_postcode": "302 45", "shipping_city": "Halmstad", "shipping_country": "SE", "sku": "EC-PRINS-500", "product_name": "Eldsberga Prinskorv 500g", "quantity_to_pack": 2}]'
              className="w-full p-3 rounded-xl border border-slate-300 font-mono text-xs text-slate-800 focus:outline-none focus:border-slate-500"
            />
            {importError && (
              <div className="mt-2 text-xs font-bold text-red-600">{importError}</div>
            )}
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                onClick={() => setShowImportModal(false)}
                className="px-4 py-2 rounded-lg border border-slate-200 text-xs font-bold text-slate-600 cursor-pointer"
              >
                Avbryt
              </button>
              <button
                onClick={handleImportSilverQueue}
                disabled={busyAction}
                className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-extrabold cursor-pointer disabled:opacity-50"
              >
                {busyAction ? 'Importerar...' : 'Ladda upp till Cosmos DB'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
