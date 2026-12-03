/**
 * Commerce Client — wishlist and orders for Jill's galleries
 *
 * STORE OF RECORD: localStorage. Not a fallback — the declared source.
 *
 * This file used to hardcode `https://api.kagami.ai/api/commerce` and treat
 * localStorage as what it degraded to when that host failed. Measured
 * 2026-09-04: api.kagami.ai serves no such vhost (TLS handshake fails,
 * "tlsv1 unrecognized name") and resolves to the same parked addresses as
 * via.placeholder.com. There is no commerce backend. So every page load ran a
 * doomed 5s fetch, swallowed the failure, printed "🔌 Commerce: Offline mode",
 * and carried a `_isOnline` flag that could never become true — and every
 * write silently accumulated in a sync queue nothing would ever drain.
 *
 * The remote layer is now OPT-IN and named. Set, before this script loads:
 *
 *   <script>window.KAGAMI_COMMERCE_API = 'https://commerce.example/api/commerce';</script>
 *
 * With no base configured, `remoteStatus()` reports `not_configured` and no
 * network call is attempted. With one configured, a failure reports
 * `unreachable` with the error text and the URL that was tried — it does not
 * silently pretend the write landed.
 *
 * Created: January 20, 2026
 * Author: Kagami (鏡)
 */

const CommerceClient = (() => {
  // Configuration. No default host: a hardcoded one that answers nothing is
  // worse than none, because it looks like the feature exists.
  const API_BASE = (typeof window !== 'undefined' && window.KAGAMI_COMMERCE_API) || null;
  const IDENTITY_ID = 'jill';
  const TIMEOUT_MS = 5000;

  // Local storage keys (fallback)
  const LS_HEARTS_KEY = 'jill_hearts_v2';
  const LS_ORDERS_KEY = 'jill_orders_v3';
  const LS_SYNC_QUEUE_KEY = 'jill_sync_queue';

  // State
  let _isOnline = false;
  // 'not_configured' | 'unreachable' | 'online'; plus the last failure text.
  let _remoteStatus = API_BASE ? 'unreachable' : 'not_configured';
  let _remoteDetail = API_BASE
    ? 'no request attempted yet'
    : 'window.KAGAMI_COMMERCE_API is unset — localStorage is the store of record';
  let _hearts = new Set();
  let _orders = [];
  let _syncQueue = [];
  let _initialized = false;

  function _defaultGallery() {
    if (typeof window !== 'undefined' && window.location?.pathname) {
      const seg = window.location.pathname.split('/').filter(Boolean).pop();
      if (seg) return seg;
    }
    return 'gallery';
  }

  function _toPriceCents(price) {
    return typeof price === 'number' && Number.isFinite(price)
      ? Math.round(price * 100)
      : null;
  }

  function _applyLocalOperation(op) {
    if (!op || !op.action) return;
    if (op.action === 'wishlist_add') {
      const id = op.data?.product_id || op.data?.id;
      if (id) _hearts.add(id);
    } else if (op.action === 'wishlist_remove') {
      const id = op.data?.product_id || op.data?.id;
      if (id) _hearts.delete(id);
    } else if (op.action === 'order_update') {
      const orderId = op.data?.order_id;
      const order = _orders.find(o => o.id === orderId);
      if (order) {
        order.status = op.data.status;
        order.updated_at = op.data.updated_at || new Date().toISOString();
        if (op.data.tracking_number) order.tracking_number = op.data.tracking_number;
        if (op.data.carrier) order.carrier = op.data.carrier;
      }
    }
  }

  async function _sendOperation(op) {
    switch (op.action) {
      case 'wishlist_add': {
        const productData = op.data || {};
        const productId = productData.product_id || productData.id;
        await _fetchWithTimeout(`${API_BASE}/wishlist`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            identity_id: IDENTITY_ID,
            product_id: productId,
            brand: productData.brand,
            item_name: productData.name || productData.item_name,
            price_cents: _toPriceCents(productData.price),
            product_url: productData.product_url,
            image_url: productData.image_url || productData.image,
            source_gallery: productData.source_gallery || _defaultGallery(),
          }),
        });
        break;
      }
      case 'wishlist_remove': {
        const productId = op.data?.product_id || op.data?.id;
        await _fetchWithTimeout(
          `${API_BASE}/wishlist/${encodeURIComponent(productId)}?identity_id=${IDENTITY_ID}`,
          { method: 'DELETE' }
        );
        break;
      }
      case 'order_update': {
        const { order_id: orderId, status, ...rest } = op.data || {};
        await _fetchWithTimeout(`${API_BASE}/orders/${encodeURIComponent(orderId)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status,
            ...rest,
          }),
        });
        break;
      }
    }
  }

  // =========================================================================
  // INITIALIZATION
  // =========================================================================

  async function initialize() {
    if (_initialized) {
      return { online: _isOnline, hearts: [..._hearts], orders: _orders };
    }

    // localStorage is the store of record, so it is read first and always.
    _loadFromLocalStorage();

    if (!API_BASE) {
      // Not a degraded mode: no backend was ever configured. Say so once,
      // truthfully, instead of printing "Offline mode" about a service that
      // does not exist.
      _isOnline = false;
      _remoteStatus = 'not_configured';
      _remoteDetail = 'window.KAGAMI_COMMERCE_API is unset — localStorage is the store of record';
    } else {
      const url = `${API_BASE}/sync/state?identity_id=${IDENTITY_ID}`;
      try {
        const state = await _fetchWithTimeout(url);
        if (state && Array.isArray(state.wishlist)) {
          _hearts = new Set(state.wishlist.map(w => w.product_id).filter(Boolean));
          _orders = Array.isArray(state.orders) ? state.orders : [];
          // Preserve offline mutations queued before this sync before flushing them.
          for (const op of _syncQueue) {
            _applyLocalOperation(op);
          }
          _isOnline = true;
          _remoteStatus = 'online';
          _remoteDetail = API_BASE;
          _saveToLocalStorage();
        } else {
          _isOnline = false;
          _remoteStatus = 'unreachable';
          _remoteDetail = `${url} answered without a wishlist field`;
          console.warn(`Commerce: ${_remoteDetail}`);
        }
      } catch (e) {
        _isOnline = false;
        _remoteStatus = 'unreachable';
        _remoteDetail = `${url} — ${e.message}`;
        console.warn(`Commerce: backend unreachable — ${_remoteDetail}`);
      }
    }

    // Process any queued operations
    if (_isOnline) {
      await _processQueue();
    }

    _initialized = true;
    return { online: _isOnline, hearts: [..._hearts], orders: _orders };
  }

  // =========================================================================
  // WISHLIST (HEARTS)
  // =========================================================================

  async function addToWishlist(productData) {
    if (!productData || typeof productData !== 'object') return false;
    const productId = productData.product_id || productData.id;
    if (!productId) return false;

    _hearts.add(productId);
    _saveToLocalStorage();

    const op = { action: 'wishlist_add', data: { ...productData, product_id: productId } };
    if (_isOnline) {
      try {
        await _sendOperation(op);
      } catch (e) {
        _queueOperation(op);
      }
    } else {
      _queueOperation(op);
    }

    return true;
  }

  async function removeFromWishlist(productId) {
    if (!productId) return false;
    _hearts.delete(productId);
    _saveToLocalStorage();

    const op = { action: 'wishlist_remove', data: { product_id: productId } };
    if (_isOnline) {
      try {
        await _sendOperation(op);
      } catch (e) {
        _queueOperation(op);
      }
    } else {
      _queueOperation(op);
    }

    return true;
  }

  async function toggleWishlist(productData) {
    if (!productData || typeof productData !== 'object') return false;
    const productId = productData.product_id || productData.id;
    if (!productId) return false;
    if (_hearts.has(productId)) {
      await removeFromWishlist(productId);
      return false;
    } else {
      await addToWishlist(productData);
      return true;
    }
  }

  function isWishlisted(productId) {
    return _hearts.has(productId);
  }

  function getWishlist() {
    return [..._hearts];
  }

  // =========================================================================
  // ORDERS
  // =========================================================================

  async function getOrders() {
    if (_isOnline) {
      try {
        const orders = await _fetchWithTimeout(`${API_BASE}/orders?identity_id=${IDENTITY_ID}`);
        _orders = orders || [];
        _saveToLocalStorage();
        return _orders;
      } catch (e) {
        _isOnline = false;
        _remoteStatus = 'unreachable';
        _remoteDetail = `${API_BASE}/orders — ${e.message}`;
        console.warn(`Commerce: order fetch failed, serving the local store — ${_remoteDetail}`);
      }
    }
    return _orders;
  }

  async function updateOrderStatus(orderId, newStatus, options = {}) {
    // Update locally
    const order = _orders.find(o => o.id === orderId);
    if (order) {
      order.status = newStatus;
      order.updated_at = new Date().toISOString();
      if (options.tracking_number) order.tracking_number = options.tracking_number;
      if (options.carrier) order.carrier = options.carrier;
    }
    _saveToLocalStorage();

    // Sync to API
    const op = { action: 'order_update', data: { order_id: orderId, status: newStatus, ...options } };
    if (_isOnline) {
      try {
        await _sendOperation(op);
      } catch (e) {
        _queueOperation(op);
      }
    } else {
      _queueOperation(op);
    }

    return order;
  }

  // =========================================================================
  // SYNC
  // =========================================================================

  async function syncToBackend() {
    if (!API_BASE) {
      return { success: false, reason: 'not_configured', detail: _remoteDetail };
    }
    if (!_isOnline) {
      try {
        const response = await _fetchWithTimeout(`${API_BASE}/sync/state?identity_id=${IDENTITY_ID}`);
        if (response) {
          _isOnline = true;
          _remoteStatus = 'online';
          _remoteDetail = API_BASE;
        }
      } catch (e) {
        _remoteStatus = 'unreachable';
        _remoteDetail = `${API_BASE}/sync/state — ${e.message}`;
        return { success: false, reason: 'unreachable', detail: _remoteDetail };
      }
    }

    await _processQueue();

    try {
      await _fetchWithTimeout(`${API_BASE}/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identity_id: IDENTITY_ID,
          hearts: [..._hearts],
          orders: _orders.map(o => ({ id: o.id, status: o.status })),
        }),
      });
      return { success: true };
    } catch (e) {
      return { success: false, reason: e.message };
    }
  }

  async function hydrateFromBackend() {
    if (!API_BASE) return null;
    try {
      const data = await _fetchWithTimeout(
        `${API_BASE}/sync/hydrate?identity_id=${IDENTITY_ID}&gallery=${encodeURIComponent(_defaultGallery())}`
      );
      if (data) {
        _hearts = new Set(Array.isArray(data.hearts) ? data.hearts : []);
        _orders = Array.isArray(data.orders) ? data.orders : [];
        _isOnline = true;
        _remoteStatus = 'online';
        _remoteDetail = API_BASE;
        _saveToLocalStorage();
        return data;
      }
    } catch (e) {
      console.warn('Hydration from backend failed:', e);
    }
    return null;
  }

  // =========================================================================
  // INTERNAL HELPERS
  // =========================================================================

  function _loadFromLocalStorage() {
    try {
      const heartsRaw = localStorage.getItem(LS_HEARTS_KEY);
      const parsedHearts = heartsRaw ? JSON.parse(heartsRaw) : [];
      _hearts = Array.isArray(parsedHearts) ? new Set(parsedHearts) : new Set();

      const ordersRaw = localStorage.getItem(LS_ORDERS_KEY);
      const parsedOrders = ordersRaw ? JSON.parse(ordersRaw) : [];
      _orders = Array.isArray(parsedOrders) ? parsedOrders : [];

      const queueRaw = localStorage.getItem(LS_SYNC_QUEUE_KEY);
      const parsedQueue = queueRaw ? JSON.parse(queueRaw) : [];
      _syncQueue = Array.isArray(parsedQueue) ? parsedQueue : [];
    } catch (e) {
      _hearts = new Set();
      _orders = [];
      _syncQueue = [];
      console.warn('Failed to load from localStorage:', e);
    }
  }

  function _saveToLocalStorage() {
    try {
      localStorage.setItem(LS_HEARTS_KEY, JSON.stringify([..._hearts]));
      localStorage.setItem(LS_ORDERS_KEY, JSON.stringify(_orders));
      localStorage.setItem(LS_SYNC_QUEUE_KEY, JSON.stringify(_syncQueue));
    } catch (e) {
      console.warn('Failed to save to localStorage:', e);
    }
  }

  function _queueOperation(op) {
    // Queueing against a backend that was never configured grows an unbounded
    // localStorage list nothing can ever drain — the write is already durable
    // in the local store, which is the store of record. Only queue when there
    // is a configured base that a later sync could actually reach.
    if (!API_BASE) return;
    op.queued_at = Date.now();
    _syncQueue.push(op);
    _saveToLocalStorage();
  }

  async function _processQueue() {
    if (_syncQueue.length === 0) return;

    const queue = [..._syncQueue];
    _syncQueue = [];
    _saveToLocalStorage();

    for (const op of queue) {
      try {
        await _sendOperation(op);
      } catch (e) {
        // Re-queue failed operations once without duplicating
        _syncQueue.push(op);
      }
    }
    _saveToLocalStorage();
  }

  async function _fetchWithTimeout(url, options = {}) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);

    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return await response.json();
    } catch (e) {
      clearTimeout(timeoutId);
      throw e;
    }
  }

  // =========================================================================
  // PUBLIC API
  // =========================================================================

  return {
    initialize,
    // Wishlist
    addToWishlist,
    removeFromWishlist,
    toggleWishlist,
    isWishlisted,
    getWishlist,
    // Orders
    getOrders,
    updateOrderStatus,
    // Sync
    syncToBackend,
    hydrateFromBackend,
    // State
    isOnline: () => _isOnline,
    /** Typed backend availability — never a bare boolean that hides WHY. */
    remoteStatus: () => ({ base: API_BASE, status: _remoteStatus, detail: _remoteDetail }),
    getState: () => ({
      hearts: [..._hearts],
      orders: _orders,
      online: _isOnline,
      remote: { base: API_BASE, status: _remoteStatus, detail: _remoteDetail },
    }),
  };
})();

// Export for modules
if (typeof module !== 'undefined' && module.exports) {
  module.exports = CommerceClient;
}

// Make available globally
if (typeof window !== 'undefined') {
  window.CommerceClient = CommerceClient;
}
