import React, { useState, useEffect, useMemo } from 'react';
import { initializeApp } from 'firebase/app';
import {
  getAuth,
  signInAnonymously,
  signInWithCustomToken,
  onAuthStateChanged,
} from 'firebase/auth';
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  getDocs,
  writeBatch,
} from 'firebase/firestore';
import {
  Package,
  ClipboardList,
  CheckCircle2,
  ArrowLeft,
  ArrowRight,
  User,
  Search,
  RefreshCw,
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
} from 'lucide-react';

// ============================================================================
// FIREBASE INITIALIZATION (MANDATORY PLATFORM CONFIG)
// ============================================================================
// Safe Firebase config loader for local Vite & Azure Static Web Apps
const rawFirebaseConfig =
  typeof __firebase_config !== "undefined"
    ? __firebase_config
    : import.meta.env.VITE_FIREBASE_CONFIG || null;

const firebaseConfig =
  typeof rawFirebaseConfig === "string"
    ? JSON.parse(rawFirebaseConfig)
    : rawFirebaseConfig;

const appId =
  typeof __app_id !== "undefined"
    ? __app_id
    : import.meta.env.VITE_APP_ID || "eldsbergachark-packing";

const app = firebaseConfig ? initializeApp(firebaseConfig) : null;
const auth = app ? getAuth(app) : null;
const db = app ? getFirestore(app) : null;

// Shared public collection path so all warehouse computers/tablets sync in real time
const COLLECTION_NAME = 'eldsbergachark_packing_orders';

// ============================================================================
// REALISTIC SAMPLE ORDERS (MATCHING silver.packing_queue SCHEMA)
// ============================================================================
const SAMPLE_ORDERS = [
  {
    id: 'order_10482',
    order_id: 10482,
    order_number: '#10482',
    order_created_utc: '2026-12-01T07:14:00Z',
    paid_at_utc: '2026-12-01T07:14:22Z',
    recipient_name: 'Anna Lindqvist',
    shipping_address_1: 'Storgatan 14B',
    shipping_postcode: '302 43',
    shipping_city: 'Halmstad',
    shipping_country: 'SE',
    recipient_phone: '+46 70 412 88 91',
    customer_note: 'Lägg gärna kylklampar extra tätt, ska ges bort som julgåva.',
    status: 'to_pack',
    claimedBy: '',
    packedBy: '',
    completedAt: null,
    items: [
      { id: '10482_1', sku: 'EC-PRINS-500', product_name: 'Eldsberga Prinskorv Hantverk 500g', quantity_to_pack: 3, done: false },
      { id: '10482_2', sku: 'EC-JULSK-1500', product_name: 'Rimmat & Kokt Julskinka Gårdsgris ca 1.5kg', quantity_to_pack: 1, done: false },
      { id: '10482_3', sku: 'EC-SENAP-250', product_name: 'Grovkornig Julsenap Eldsberga 250g', quantity_to_pack: 2, done: false },
      { id: '10482_4', sku: 'EC-LEVER-300', product_name: 'Gräddleverpastej Original 300g', quantity_to_pack: 2, done: false },
    ],
  },
  {
    id: 'order_10483',
    order_id: 10483,
    order_number: '#10483',
    order_created_utc: '2026-12-01T07:42:00Z',
    paid_at_utc: '2026-12-01T07:42:15Z',
    recipient_name: 'Johan Bergström',
    shipping_address_1: 'Kungsportsavenyen 31',
    shipping_postcode: '411 36',
    shipping_city: 'Göteborg',
    shipping_country: 'SE',
    recipient_phone: '+46 73 991 20 14',
    customer_note: '',
    status: 'to_pack',
    claimedBy: '',
    packedBy: '',
    completedAt: null,
    items: [
      { id: '10483_1', sku: 'EC-ISTER-400', product_name: 'Småländsk Isterband Lättrökt 400g', quantity_to_pack: 4, done: false },
      { id: '10483_2', sku: 'EC-RÖKT-350', product_name: 'Alspånsrökt Sidfläsk Bit 350g', quantity_to_pack: 2, done: false },
      { id: '10483_3', sku: 'EC-FALUK-800', product_name: 'Gammaldags Falukorv 80% Kött 800g', quantity_to_pack: 2, done: false },
    ],
  },
  {
    id: 'order_10484',
    order_id: 10484,
    order_number: '#10484',
    order_created_utc: '2026-12-01T08:05:00Z',
    paid_at_utc: '2026-12-01T08:05:40Z',
    recipient_name: 'Maja Söderberg',
    shipping_address_1: 'Drottninggatan 88',
    shipping_postcode: '111 36',
    shipping_city: 'Stockholm',
    shipping_country: 'SE',
    recipient_phone: '+46 76 301 55 12',
    customer_note: 'Portkod 4412. Ring vid leverans om ingen öppnar.',
    status: 'packing',
    claimedBy: 'Marcus',
    packedBy: '',
    completedAt: null,
    items: [
      { id: '10484_1', sku: 'EC-LÅDA-DELI', product_name: 'Eldsberga Stora Charklådan (6 sorter)', quantity_to_pack: 1, done: true },
      { id: '10484_2', sku: 'EC-SALAMI-200', product_name: 'Vitlökssalami Lufttorkad 200g', quantity_to_pack: 2, done: true },
      { id: '10484_3', sku: 'EC-KÖTTB-600', product_name: 'Hemrullade Köttbullar Kylda 600g', quantity_to_pack: 3, done: false },
    ],
  },
  {
    id: 'order_10485',
    order_id: 10485,
    order_number: '#10485',
    order_created_utc: '2026-12-01T08:19:00Z',
    paid_at_utc: '2026-12-01T08:19:50Z',
    recipient_name: 'Henrik Nyström',
    shipping_address_1: 'Södra Förstadsgatan 22',
    shipping_postcode: '211 43',
    shipping_city: 'Malmö',
    shipping_country: 'SE',
    recipient_phone: '+46 70 812 33 09',
    customer_note: '',
    status: 'to_pack',
    claimedBy: '',
    packedBy: '',
    completedAt: null,
    items: [
      { id: '10485_1', sku: 'EC-CHOR-360', product_name: 'Kryddig Chorizo Färskkorv 360g', quantity_to_pack: 3, done: false },
      { id: '10485_2', sku: 'EC-BACON-280', product_name: 'Torrsaltat Hantverksbacon 280g', quantity_to_pack: 4, done: false },
    ],
  },
  {
    id: 'order_10481',
    order_id: 10481,
    order_number: '#10481',
    order_created_utc: '2026-12-01T06:30:00Z',
    paid_at_utc: '2026-12-01T06:30:11Z',
    recipient_name: 'Karin Ekström',
    shipping_address_1: 'Västergatan 9',
    shipping_postcode: '432 44',
    shipping_city: 'Varberg',
    shipping_country: 'SE',
    recipient_phone: '+46 72 554 19 80',
    customer_note: '',
    status: 'done',
    claimedBy: 'Sara',
    packedBy: 'Sara',
    completedAt: '2026-12-01T07:10:00Z',
    items: [
      { id: '10481_1', sku: 'EC-FALUK-800', product_name: 'Gammaldags Falukorv 80% Kött 800g', quantity_to_pack: 2, done: true },
      { id: '10481_2', sku: 'EC-PRINS-500', product_name: 'Eldsberga Prinskorv Hantverk 500g', quantity_to_pack: 2, done: true },
    ],
  },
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

/**
 * Groups flat rows from silver.packing_queue (one row per line item)
 * into structured order documents ready for Firestore.
 */
function groupFlatQueueRowsToOrders(rows) {
  const map = new Map();
  rows.forEach((row, idx) => {
    const orderId = row.order_id ?? row.orderId;
    if (!orderId) return;
    const docId = `order_${orderId}`;

    if (!map.has(docId)) {
      map.set(docId, {
        id: docId,
        order_id: Number(orderId),
        order_number: String(row.order_number || `#${orderId}`),
        order_created_utc: row.order_created_utc || new Date().toISOString(),
        paid_at_utc: row.paid_at_utc || row.order_created_utc || new Date().toISOString(),
        recipient_name: row.recipient_name || 'Okänd mottagare',
        shipping_address_1: row.shipping_address_1 || '',
        shipping_postcode: row.shipping_postcode || '',
        shipping_city: row.shipping_city || '',
        shipping_country: row.shipping_country || 'SE',
        recipient_phone: row.recipient_phone || '',
        customer_note: row.customer_note || '',
        status: 'to_pack',
        claimedBy: '',
        packedBy: '',
        completedAt: null,
        items: [],
      });
    }

    const orderObj = map.get(docId);
    orderObj.items.push({
      id: `${orderId}_${row.sku || idx}_${idx}`,
      sku: String(row.sku || 'NO-SKU'),
      product_name: String(row.product_name || 'Okänd produkt'),
      quantity_to_pack: Number(row.quantity_to_pack || 1),
      done: false,
    });
  });

  return Array.from(map.values());
}

// ============================================================================
// MAIN APPLICATION COMPONENT
// ============================================================================
export default function App() {
  // Auth & Real-Time Firestore State
  const [user, setUser] = useState(null);
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [syncError, setSyncError] = useState(null);
  const [lastSyncTime, setLastSyncTime] = useState(null);

  // Navigation & Active Worker State
  const [activeTab, setActiveTab] = useState('overview'); // 'overview' | 'worker'
  const [activeOrderId, setActiveOrderId] = useState(null);
  const [workerName, setWorkerName] = useState('Packare 1');
  const [editingWorker, setEditingWorker] = useState(false);

  // Overview Filter & Search State
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'to_pack' | 'packing' | 'done'
  const [searchQuery, setSearchQuery] = useState('');

  // UI Modals & Toast Feedback (Never using window.alert / window.confirm)
  const [toast, setToast] = useState(null);
  const [showImportModal, setShowImportModal] = useState(false);
  const [importJsonText, setImportJsonText] = useState('');
  const [importError, setImportError] = useState('');
  const [confirmEarlyComplete, setConfirmEarlyComplete] = useState(false);
  const [confirmResetModal, setConfirmResetModal] = useState(false);
  const [busyAction, setBusyAction] = useState(false);

  const showToast = (message, type = 'success') => {
    setToast({ message, type, id: Date.now() });
  };

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(timer);
  }, [toast]);

  // 1. Initialize Firebase Authentication FIRST
  useEffect(() => {
	  const initAuth = async () => {
  if (!auth) {
    // Local mode without Firebase configured yet
    setUser({ uid: "local-demo-user", isAnonymous: true });
    return;
  }
  try {
    await signInAnonymously(auth);
  } catch (err) {
    console.error("Auth error:", err);
  }
};
	if (!auth) return;
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
    });
    return () => unsubscribe();
  }, []);

  // 2. Real-time Firestore Listener (onSnapshot) for Live Multi-Browser Sync
  useEffect(() => {
	if (!db || !user) {
    setLoading(false);
    return;
  }
    const ordersColRef = collection(db, 'artifacts', appId, 'public', 'data', COLLECTION_NAME);

    const unsubscribe = onSnapshot(
      ordersColRef,
      async (snapshot) => {
        setSyncError(null);
        setLastSyncTime(new Date());

        if (snapshot.empty && loading) {
          // Auto-seed sample orders on very first boot so multi-instance sync works immediately
          try {
            const batch = writeBatch(db);
            SAMPLE_ORDERS.forEach((sample) => {
              const docRef = doc(db, 'artifacts', appId, 'public', 'data', COLLECTION_NAME, sample.id);
              batch.set(docRef, sample);
            });
            await batch.commit();
          } catch (seedErr) {
            console.error('Auto-seed error:', seedErr);
          }
          setLoading(false);
          return;
        }

        const fetched = snapshot.docs.map((d) => ({
          id: d.id,
          ...d.data(),
        }));

        // Sort oldest-first in JavaScript memory (no Firestore composite index required)
        fetched.sort((a, b) => {
          const tA = new Date(a.order_created_utc || 0).getTime();
          const tB = new Date(b.order_created_utc || 0).getTime();
          return tA - tB;
        });

        setOrders(fetched);
        setLoading(false);
      },
      (err) => {
        console.error('Firestore snapshot error:', err);
        setSyncError('Tappade realtidskoppling till databasen.');
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, [user]);

  // Derived Counts & Filtered Orders
  const counts = useMemo(() => {
    return {
      to_pack: orders.filter((o) => o.status === 'to_pack').length,
      packing: orders.filter((o) => o.status === 'packing').length,
      done: orders.filter((o) => o.status === 'done').length,
      total: orders.length,
    };
  }, [orders]);

  const filteredOrders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return orders.filter((order) => {
      if (statusFilter !== 'all' && order.status !== statusFilter) return false;
      if (!q) return true;
      const matchOrderNum = (order.order_number || '').toLowerCase().includes(q);
      const matchName = (order.recipient_name || '').toLowerCase().includes(q);
      const matchCity = (order.shipping_city || '').toLowerCase().includes(q);
      const matchWorker = (order.claimedBy || '').toLowerCase().includes(q);
      const matchSku = (order.items || []).some(
        (it) =>
          (it.sku || '').toLowerCase().includes(q) ||
          (it.product_name || '').toLowerCase().includes(q)
      );
      return matchOrderNum || matchName || matchCity || matchWorker || matchSku;
    });
  }, [orders, statusFilter, searchQuery]);

  const activeOrder = useMemo(() => {
    if (!activeOrderId) return null;
    return orders.find((o) => o.id === activeOrderId) || null;
  }, [orders, activeOrderId]);

  // ============================================================================
  // FIRESTORE REAL-TIME MUTATION HANDLERS
  // ============================================================================
  const handleClaimOrder = async (order) => {
    if (!user || !order) return;
    const cleanWorker = workerName.trim() || 'Packare';

    // Immediately switch UI for zero-latency warehouse feel
    setActiveOrderId(order.id);
    setActiveTab('worker');
    setConfirmEarlyComplete(false);

    if (order.status === 'done') {
      return;
    }

    try {
      const orderRef = doc(db, 'artifacts', appId, 'public', 'data', COLLECTION_NAME, order.id);
      await updateDoc(orderRef, {
        status: 'packing',
        claimedBy: cleanWorker,
        claimedAt: new Date().toISOString(),
      });
      showToast(`Order ${order.order_number} tilldelad ${cleanWorker}`, 'info');
    } catch (err) {
      console.error('Error claiming order:', err);
      showToast('Kunde inte låsa ordern i databasen', 'error');
    }
  };

  const handleReleaseOrder = async (order) => {
    if (!user || !order) return;
    try {
      const orderRef = doc(db, 'artifacts', appId, 'public', 'data', COLLECTION_NAME, order.id);
      await updateDoc(orderRef, {
        status: 'to_pack',
        claimedBy: '',
      });
      setActiveOrderId(null);
      setActiveTab('overview');
      showToast(`Order ${order.order_number} återförd till Att packa`, 'info');
    } catch (err) {
      console.error('Error releasing order:', err);
      showToast('Kunde inte släppa ordern', 'error');
    }
  };

  const handleToggleItemDone = async (order, itemId, targetDoneState) => {
    if (!user || !order) return;
    const updatedItems = (order.items || []).map((item) =>
      item.id === itemId ? { ...item, done: targetDoneState } : item
    );

    try {
      const orderRef = doc(db, 'artifacts', appId, 'public', 'data', COLLECTION_NAME, order.id);
      await updateDoc(orderRef, {
        items: updatedItems,
        // Ensure status stays 'packing' if an item is modified
        status: order.status === 'to_pack' ? 'packing' : order.status,
        claimedBy: order.claimedBy || workerName.trim() || 'Packare',
      });
    } catch (err) {
      console.error('Error updating item state:', err);
      showToast('Kunde inte uppdatera artikelstatus', 'error');
    }
  };

  const handleCompleteOrder = async (order, forceAllDone = false) => {
    if (!user || !order) return;
    const cleanWorker = workerName.trim() || order.claimedBy || 'Packare';

    const finalizedItems = forceAllDone
      ? (order.items || []).map((it) => ({ ...it, done: true }))
      : order.items || [];

    try {
      const orderRef = doc(db, 'artifacts', appId, 'public', 'data', COLLECTION_NAME, order.id);
      await updateDoc(orderRef, {
        status: 'done',
        items: finalizedItems,
        packedBy: cleanWorker,
        completedAt: new Date().toISOString(),
      });

      setConfirmEarlyComplete(false);
      showToast(`Order ${order.order_number} markerad som KLAR!`, 'success');

      // Find next oldest order waiting in 'to_pack' so worker can keep moving fast
      const nextOrder = orders.find((o) => o.id !== order.id && o.status === 'to_pack');
      if (nextOrder) {
        setActiveOrderId(null);
      } else {
        setActiveOrderId(null);
        setActiveTab('overview');
      }
    } catch (err) {
      console.error('Error completing order:', err);
      showToast('Kunde inte klarmarkera ordern', 'error');
    }
  };

  const handleReopenDoneOrder = async (order) => {
    if (!user || !order) return;
    const cleanWorker = workerName.trim() || 'Packare';
    try {
      const orderRef = doc(db, 'artifacts', appId, 'public', 'data', COLLECTION_NAME, order.id);
      await updateDoc(orderRef, {
        status: 'packing',
        claimedBy: cleanWorker,
        completedAt: null,
      });
      setActiveOrderId(order.id);
      setActiveTab('worker');
      showToast(`Order ${order.order_number} öppnad igen för kontroll`, 'info');
    } catch (err) {
      console.error('Error reopening order:', err);
      showToast('Kunde inte öppna ordern igen', 'error');
    }
  };

  const handleResetSampleData = async () => {
    if (!user) return;
    setBusyAction(true);
    try {
      const colRef = collection(db, 'artifacts', appId, 'public', 'data', COLLECTION_NAME);
      const existing = await getDocs(colRef);
      const batch = writeBatch(db);

      existing.docs.forEach((d) => {
        batch.delete(d.ref);
      });

      SAMPLE_ORDERS.forEach((sample) => {
        const newRef = doc(db, 'artifacts', appId, 'public', 'data', COLLECTION_NAME, sample.id);
        batch.set(newRef, sample);
      });

      await batch.commit();
      setActiveOrderId(null);
      setConfirmResetModal(false);
      showToast('Exempelordrar återställda i realtid för alla enheter', 'success');
    } catch (err) {
      console.error('Reset error:', err);
      showToast('Fel vid återställning av data', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleImportSilverQueue = async () => {
    setImportError('');
    if (!importJsonText.trim()) {
      setImportError('Klistra in JSON från silver.packing_queue först.');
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
      const batch = writeBatch(db);
      groupedOrders.forEach((ord) => {
        const ref = doc(db, 'artifacts', appId, 'public', 'data', COLLECTION_NAME, ord.id);
        batch.set(ref, ord);
      });
      await batch.commit();

      setShowImportModal(false);
      setImportJsonText('');
      showToast(`Importerade ${groupedOrders.length} ordrar från silver.packing_queue`, 'success');
    } catch (err) {
      setImportError(`Ogiltig JSON: ${err.message}`);
    } finally {
      setBusyAction(false);
    }
  };

  // ============================================================================
  // SUB-COMPONENTS FOR CLARITY & SPEED
  // ============================================================================
  const renderOrderCard = (order) => {
    const totalQty = (order.items || []).reduce((acc, it) => acc + (it.quantity_to_pack || 1), 0);
    const doneQty = (order.items || [])
      .filter((it) => it.done)
      .reduce((acc, it) => acc + (it.quantity_to_pack || 1), 0);
    const isClaimedByOther =
      order.status === 'packing' &&
      order.claimedBy &&
      order.claimedBy.toLowerCase() !== workerName.trim().toLowerCase();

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
        {/* Top Row: Order Number, Timestamp & Status Badge */}
        <div>
          <div className="flex items-center justify-between gap-2 mb-2">
            <div className="flex items-center gap-2">
              <span className="text-lg font-extrabold tracking-tight text-slate-900">
                {order.order_number}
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
                {order.claimedBy || 'Pågår'}
              </span>
            )}
            {order.status === 'done' && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                <Check className="w-3 h-3" />
                Klar
              </span>
            )}
          </div>

          {/* Recipient & Destination */}
          <div className="text-sm font-semibold text-slate-800">{order.recipient_name}</div>
          <div className="text-xs text-slate-500 flex items-center gap-1 mt-0.5">
            <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span>
              {order.shipping_postcode} {order.shipping_city} ({order.shipping_country})
            </span>
          </div>

          {/* Highlighted Customer Note if present */}
          {order.customer_note && (
            <div className="mt-2.5 p-2 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-1.5">
              <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span className="font-medium leading-snug">{order.customer_note}</span>
            </div>
          )}

          {/* Compact Item Preview */}
          <div className="mt-3 pt-2.5 border-t border-slate-100 space-y-1">
            {(order.items || []).slice(0, 3).map((item) => (
              <div key={item.id} className="flex items-center justify-between text-xs">
                <span
                  className={`truncate pr-2 ${
                    item.done ? 'line-through text-slate-400' : 'text-slate-700 font-medium'
                  }`}
                >
                  {item.product_name}
                </span>
                <span
                  className={`shrink-0 font-bold px-1.5 py-0.2 rounded ${
                    item.done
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

        {/* Bottom Footer: Total Units & Fast Action Button */}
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
            <button
              onClick={() => handleReopenDoneOrder(order)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-slate-600 border border-slate-200 text-xs font-semibold cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              Öppna igen
            </button>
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
      {/* TOP BAR: BRANDING, SYNC STATUS, WORKER IDENTITY & DATA TOOLS */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          {/* Brand & Live Sync Pill */}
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
                    Live Sync Active
                    {lastSyncTime && (
                      <span className="text-slate-400 font-normal hidden md:inline">
                        ({lastSyncTime.toLocaleTimeString('sv-SE')})
                      </span>
                    )}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Primary Navigation Tabs (Overview vs Worker) */}
          <nav className="flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200">
            <button
              onClick={() => setActiveTab('overview')}
              className={`flex items-center gap-2 px-3.5 sm:px-5 py-2 rounded-lg text-sm font-bold transition-colors cursor-pointer ${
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
              className={`flex items-center gap-2 px-3.5 sm:px-5 py-2 rounded-lg text-sm font-bold transition-colors cursor-pointer ${
                activeTab === 'worker'
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Package className="w-4 h-4" />
              <span>Packa (Worker)</span>
              {activeOrder && (
                <span className="px-1.5 py-0.2 text-xs rounded-md bg-indigo-500 text-white font-extrabold">
                  {activeOrder.order_number}
                </span>
              )}
            </button>
          </nav>

          {/* Right Controls: Worker Name & Queue Tools */}
          <div className="flex items-center gap-2">
            {/* Worker Identity Selector */}
            <div className="flex items-center bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5">
              <User className="w-4 h-4 text-slate-500 mr-1.5 shrink-0" />
              {editingWorker ? (
                <input
                  type="text"
                  value={workerName}
                  onChange={(e) => setWorkerName(e.target.value)}
                  onBlur={() => setEditingWorker(false)}
                  onKeyDown={(e) => e.key === 'Enter' && setEditingWorker(false)}
                  autoFocus
                  className="w-24 sm:w-28 text-xs font-bold text-slate-900 bg-white border border-indigo-400 rounded px-1.5 py-0.5 outline-none"
                />
              ) : (
                <button
                  onClick={() => setEditingWorker(true)}
                  title="Klicka för att byta namn på packare"
                  className="text-xs font-bold text-slate-800 hover:text-indigo-600 cursor-pointer truncate max-w-[90px] sm:max-w-[120px]"
                >
                  {workerName || 'Ange namn'}
                </button>
              )}
            </div>

            {/* Import JSON from silver.packing_queue */}
            <button
              onClick={() => setShowImportModal(true)}
              title="Importera JSON från silver.packing_queue"
              className="hidden md:inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Importera kö</span>
            </button>

            {/* Reset / Seed Sample Orders */}
            <button
              onClick={() => setConfirmResetModal(true)}
              title="Återställ exempelordrar"
              className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-600 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">Återställ demo</span>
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
          {/* Top KPI Summary Cards & Search Controls */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-6">
            {/* Status Filter Pills */}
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

            {/* Instant Search Bar */}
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
              Ansluter till live-databas...
            </div>
          ) : statusFilter === 'all' ? (
            /* 3-COLUMN KANBAN BOARD FOR INSTANT WAREHOUSE VISIBILITY */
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
            /* FILTERED SINGLE-STATUS GRID */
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
          TAB 2: WORKER (ACTIVE PACKING STATION - TWO LISTS: TO HANDLE & DONE)
      ======================================================================== */}
      {activeTab === 'worker' && (
        <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6">
          {!activeOrder ? (
            /* QUICK-PICK NEXT ORDER QUEUE WHEN NO ORDER IS CURRENTLY OPEN */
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

                {/* Resume orders already claimed by this worker */}
                {orders.filter((o) => o.status === 'packing').length > 0 && (
                  <div className="mb-6">
                    <div className="text-xs font-extrabold uppercase tracking-wider text-indigo-700 mb-2">
                      Pågående packning
                    </div>
                    <div className="space-y-2">
                      {orders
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
                                  {ord.order_number}
                                </span>
                                <span className="text-xs font-bold px-2 py-0.5 rounded bg-indigo-600 text-white">
                                  Packas av {ord.claimedBy || 'Okänd'}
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

                {/* Ready to pack queue */}
                <div className="text-xs font-extrabold uppercase tracking-wider text-slate-500 mb-2">
                  Väntar i kö ({counts.to_pack})
                </div>
                <div className="space-y-2.5">
                  {orders
                    .filter((o) => o.status === 'to_pack')
                    .map((ord, idx) => {
                      const totalUnits = (ord.items || []).reduce(
                        (sum, it) => sum + (it.quantity_to_pack || 1),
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
                                {ord.order_number}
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
                            {ord.customer_note && (
                              <div className="text-xs font-semibold text-amber-800 mt-1 flex items-center gap-1">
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
            /* ACTIVE ORDER PACKING WORKSPACE */
            (() => {
              const items = activeOrder.items || [];
              const toHandleItems = items.filter((it) => !it.done);
              const doneItems = items.filter((it) => it.done);
              const totalCount = items.length;
              const doneCount = doneItems.length;
              const allItemsDone = totalCount > 0 && toHandleItems.length === 0;
              const progressPct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;

              return (
                <div className="space-y-5">
                  {/* Active Order Header Card */}
                  <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs">
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                      {/* Left: Order Info & Address */}
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <button
                            onClick={() => setActiveOrderId(null)}
                            className="inline-flex items-center gap-1 text-xs font-bold text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 px-2.5 py-1.5 rounded-lg cursor-pointer"
                          >
                            <ArrowLeft className="w-3.5 h-3.5" />
                            Byt order
                          </button>

                          <h2 className="text-2xl font-black tracking-tight text-slate-900">
                            Order {activeOrder.order_number}
                          </h2>

                          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold bg-indigo-100 text-indigo-900">
                            <User className="w-3.5 h-3.5" />
                            Packas av: {activeOrder.claimedBy || workerName}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-slate-700 pt-1">
                          <span className="font-bold text-slate-900">
                            {activeOrder.recipient_name}
                          </span>
                          <span className="inline-flex items-center gap-1 text-slate-600">
                            <MapPin className="w-4 h-4 text-slate-400" />
                            {activeOrder.shipping_address_1}, {activeOrder.shipping_postcode}{' '}
                            {activeOrder.shipping_city} ({activeOrder.shipping_country})
                          </span>
                          {activeOrder.recipient_phone && (
                            <span className="inline-flex items-center gap-1 text-slate-600">
                              <Phone className="w-4 h-4 text-slate-400" />
                              {activeOrder.recipient_phone}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Right: Release Order & Complete Order CTA */}
                      <div className="flex flex-wrap items-center gap-2.5">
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
                          <span>Order Done</span>
                        </button>
                      </div>
                    </div>

                    {/* Customer Note Alert Box */}
                    {activeOrder.customer_note && (
                      <div className="mt-4 p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 flex items-center gap-2.5">
                        <AlertCircle className="w-5 h-5 text-amber-600 shrink-0" />
                        <div className="text-sm">
                          <span className="font-extrabold uppercase text-xs tracking-wider text-amber-800 mr-2">
                            Kundnotering:
                          </span>
                          <span className="font-semibold">{activeOrder.customer_note}</span>
                        </div>
                      </div>
                    )}

                    {/* Progress Bar */}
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

                  {/* Early Completion Confirmation Inline Banner (if items remain in To Handle) */}
                  {confirmEarlyComplete && !allItemsDone && (
                    <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 text-sm text-amber-950">
                        <AlertCircle className="w-5 h-5 text-amber-600 shrink-0" />
                        <span>
                          Det finns fortfarande <strong>{toHandleItems.length} oplockade rader</strong> i
                          "Att plocka". Vill du markera hela ordern som klar ändå?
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

                  {/* TWO-COLUMN PICKING WORKSPACE: "TO HANDLE" vs "DONE" */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
                    {/* LEFT LIST: TO HANDLE (CLICK ANYWHERE ON ITEM TO MOVE TO DONE) */}
                    <section className="bg-white rounded-2xl border-2 border-slate-200 p-4 sm:p-5 shadow-xs">
                      <div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-100">
                        <div className="flex items-center gap-2">
                          <ClipboardList className="w-5 h-5 text-amber-600" />
                          <h3 className="text-base font-extrabold text-slate-900">
                            Att plocka (To Handle)
                          </h3>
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
                            Klicka på <strong>Order Done</strong> för att skicka ordern till Klara.
                          </p>
                          <button
                            onClick={() => handleCompleteOrder(activeOrder, false)}
                            className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-extrabold shadow-sm cursor-pointer"
                          >
                            <CheckCircle2 className="w-5 h-5" />
                            Order Done
                          </button>
                        </div>
                      ) : (
                        <div className="space-y-2.5">
                          {toHandleItems.map((item) => (
                            <button
                              key={item.id}
                              onClick={() => handleToggleItemDone(activeOrder, item.id, true)}
                              className="w-full text-left p-4 rounded-xl border-2 border-slate-200 hover:border-emerald-500 hover:bg-emerald-50/40 active:bg-emerald-100/60 transition-colors flex items-center justify-between gap-4 group cursor-pointer"
                            >
                              <div className="flex items-center gap-3.5 min-w-0">
                                {/* Prominent Quantity Box */}
                                <div className="w-14 h-14 rounded-xl bg-slate-900 group-hover:bg-emerald-600 text-white flex flex-col items-center justify-center shrink-0 transition-colors">
                                  <span className="text-xl font-black leading-none">
                                    {item.quantity_to_pack}x
                                  </span>
                                  <span className="text-[10px] font-bold uppercase opacity-75 mt-0.5">
                                    antal
                                  </span>
                                </div>

                                <div className="min-w-0">
                                  <div className="text-xs font-mono font-bold text-slate-500">
                                    SKU: {item.sku}
                                  </div>
                                  <div className="text-base font-extrabold text-slate-900 leading-snug mt-0.5">
                                    {item.product_name}
                                  </div>
                                </div>
                              </div>

                              <div className="shrink-0 flex items-center gap-1.5 text-xs font-extrabold text-slate-400 group-hover:text-emerald-700">
                                <span className="hidden sm:inline">Plocka</span>
                                <div className="w-8 h-8 rounded-lg border border-slate-200 group-hover:border-emerald-500 group-hover:bg-emerald-600 group-hover:text-white flex items-center justify-center">
                                  <Check className="w-4 h-4" />
                                </div>
                              </div>
                            </button>
                          ))}
                        </div>
                      )}
                    </section>

                    {/* RIGHT LIST: DONE (CLICK ITEM OR BACK ARROW BUTTON TO SEND BACK TO TO HANDLE) */}
                    <section className="bg-white rounded-2xl border-2 border-emerald-200/80 p-4 sm:p-5 shadow-xs">
                      <div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-100">
                        <div className="flex items-center gap-2">
                          <ShieldCheck className="w-5 h-5 text-emerald-600" />
                          <h3 className="text-base font-extrabold text-slate-900">
                            Plockade (Done)
                          </h3>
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
                              key={item.id}
                              onClick={() => handleToggleItemDone(activeOrder, item.id, false)}
                              role="button"
                              tabIndex={0}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  handleToggleItemDone(activeOrder, item.id, false);
                                }
                              }}
                              title="Klicka för att flytta tillbaka till Att plocka"
                              className="w-full p-3.5 rounded-xl border border-emerald-200 bg-emerald-50/50 hover:bg-amber-50/70 hover:border-amber-300 transition-colors flex items-center justify-between gap-3 group cursor-pointer"
                            >
                              <div className="flex items-center gap-3 min-w-0">
                                {/* Back Arrow Undo Button */}
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleToggleItemDone(activeOrder, item.id, false);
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
                                  <div className="text-[11px] font-mono font-bold text-emerald-800/70">
                                    {item.sku}
                                  </div>
                                  <div className="text-sm font-bold text-slate-800 truncate">
                                    {item.product_name}
                                  </div>
                                </div>
                              </div>

                              <span className="text-xs font-bold text-emerald-700 group-hover:text-amber-800 shrink-0">
                                {`Ångra`}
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
          MODAL 1: IMPORT JSON FROM silver.packing_queue
      ======================================================================== */}
      {showImportModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-xl w-full p-6 shadow-xl">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg font-extrabold text-slate-900">
                Importera ordrar från silver.packing_queue
              </h3>
              <button
                onClick={() => setShowImportModal(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-600 mb-3 leading-relaxed">
              Klistra in en JSON-array med rader från <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">silver.packing_queue</code> (med fälten{' '}
              <code className="font-mono">order_id, order_number, recipient_name, sku, product_name, quantity_to_pack</code>). Raderna grupperas automatiskt per order och synkas direkt till alla packstationer.
            </p>
            <textarea
              rows={7}
              value={importJsonText}
              onChange={(e) => setImportJsonText(e.target.value)}
              placeholder='[{"order_id": 10501, "order_number": "#10501", "recipient_name": "Erik Svensson", "shipping_postcode": "302 45", "shipping_city": "Halmstad", "shipping_country": "SE", "sku": "EC-PRINS-500", "product_name": "Eldsberga Prinskorv 500g", "quantity_to_pack": 2}]'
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
                {busyAction ? 'Importerar...' : 'Ladda upp till packkö'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================
          MODAL 2: CONFIRM RESET SAMPLE ORDERS
      ======================================================================== */}
      {confirmResetModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-6 shadow-xl">
            <h3 className="text-lg font-extrabold text-slate-900 mb-2">
              Återställ exempelordrar?
            </h3>
            <p className="text-sm text-slate-600 mb-5">
              Detta återställer demokön med 5 ordrar för Eldsberga Chark i den delade databasen så alla öppna webbläsare uppdateras.
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                onClick={() => setConfirmResetModal(false)}
                className="px-4 py-2 rounded-lg border border-slate-200 text-xs font-bold text-slate-700 cursor-pointer"
              >
                Avbryt
              </button>
              <button
                onClick={handleResetSampleData}
                disabled={busyAction}
                className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-extrabold cursor-pointer disabled:opacity-50"
              >
                {busyAction ? 'Återställer...' : 'Återställ nu'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}