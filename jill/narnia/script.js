/**
 * ═══════════════════════════════════════════════════════════════════════════
 * THE EVENING EDIT — For Jill
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Every interaction is intentional.
 * Every animation tells a story.
 * Hearts sync across galleries because love persists.
 *
 * — Kagami, January 2026
 */

(function() {
    'use strict';

    // Boot marker (debug + sanity check)
    window.__evening_edit_boot = Date.now();

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function safeProductUrl(raw) {
        if (typeof raw !== 'string' || !raw.trim()) return null;
        try {
            const base = typeof window !== 'undefined' && window.location?.origin
                ? window.location.origin
                : 'https://awktavian.github.io';
            const parsed = new URL(raw, base);
            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                return parsed.href;
            }
        } catch {
            return null;
        }
        return null;
    }

    function findCardByProductId(productId) {
        for (const el of document.querySelectorAll('.product-card')) {
            if (el.dataset?.productId === String(productId)) return el;
        }
        return null;
    }

    // ═══════════════════════════════════════════════════════════════════════
    // HEARTS PERSISTENCE — Synced across galleries
    // ═══════════════════════════════════════════════════════════════════════

    const HEARTS_KEYS = {
        evening: 'jill_evening_hearts',
        wardrobe: 'jill_wardrobe_hearts',
        history: 'jill_hearts_history'
    };

    // Shared state across Jill galleries
    const ORDER_STATE_KEY = 'jill_order_state_v1';
    // Values: 'wishlisted' | 'considering' | 'ordered' | 'purchased' | 'owned' | 'returned'

    // === STORAGE HELPERS (ART-H12) START ===
    // localStorage is the store of record, so its rows are untrusted input:
    // every read/write path rebuilds a clean view through these helpers and
    // persists only that view. Well-formed rows round-trip unchanged.

    function cleanHeartIds(raw) {
        if (!Array.isArray(raw)) return [];
        const seen = new Set();
        const out = [];
        for (const id of raw) {
            if (typeof id !== 'string' || id.length === 0 || seen.has(id)) continue;
            seen.add(id);
            out.push(id);
        }
        return out;
    }

    function cleanOrderState(raw) {
        const KNOWN_ORDER_STATUSES = ['wishlisted', 'considering', 'ordered', 'purchased', 'owned', 'returned'];
        const out = {};
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
        for (const productId of Object.keys(raw)) {
            if (typeof productId !== 'string' || productId.length === 0 || productId === '__proto__') continue;
            const entry = raw[productId];
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
            if (!KNOWN_ORDER_STATUSES.includes(entry.status)) continue;
            const at = entry.updated_at;
            out[productId] = {
                status: entry.status,
                updated_at: (typeof at === 'number' && Number.isFinite(at) && at >= 0) ? at : 0,
            };
        }
        return out;
    }

    function cleanBadges(raw) {
        const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0) ? v : 0;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { favorites: 0, orders: 0 };
        return { favorites: num(raw.favorites), orders: num(raw.orders) };
    }

    function cleanHeartsHistory(raw) {
        if (!Array.isArray(raw)) return [];
        const out = [];
        for (const entry of raw) {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
            const ts = entry.timestamp;
            const cleanEntry = {
                items: cleanHeartIds(entry.items),
                timestamp: (typeof ts === 'number' && Number.isFinite(ts) && ts >= 0) ? ts : 0,
            };
            if (typeof entry.gallery === 'string' && entry.gallery.length > 0) {
                cleanEntry.gallery = entry.gallery;
            }
            out.push(cleanEntry);
        }
        return out;
    }

    function cleanOrderDetails(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
        const out = {};
        for (const key of Object.keys(raw)) {
            if (key === '__proto__') continue;
            if (typeof raw[key] === 'string') out[key] = raw[key];
        }
        return out;
    }

    function cleanOrdersList(raw) {
        if (!Array.isArray(raw)) return [];
        const out = [];
        for (const order of raw) {
            if (!order || typeof order !== 'object' || Array.isArray(order)) continue;
            if (typeof order.id !== 'string' || order.id.length === 0) continue;
            const str = (v) => (typeof v === 'string' ? v : '');
            const at = order.updated_at;
            out.push({
                id: order.id,
                kind: str(order.kind),
                active: order.active === true,
                brand: str(order.brand),
                item: str(order.item),
                size: str(order.size),
                total: str(order.total),
                status: str(order.status),
                product_ids: cleanHeartIds(order.product_ids),
                local_images: cleanHeartIds(order.local_images),
                details: cleanOrderDetails(order.details),
                updated_at: (typeof at === 'number' && Number.isFinite(at) && at >= 0) ? at : 0,
            });
        }
        return out;
    }
    // === STORAGE HELPERS END ===

    function loadOrderState() {
        try {
            return cleanOrderState(JSON.parse(localStorage.getItem(ORDER_STATE_KEY) || '{}'));
        } catch {
            return {};
        }
    }

    function saveOrderState(state) {
        try {
            localStorage.setItem(ORDER_STATE_KEY, JSON.stringify(cleanOrderState(state)));
        } catch (e) {
            console.warn('Could not save order state:', e);
        }
    }

    function getItemStatus(productId) {
        const state = loadOrderState();
        return state[productId]?.status || null;
    }

    function setItemStatus(productId, status) {
        const state = loadOrderState();
        state[productId] = {
            status,
            updated_at: Date.now(),
        };
        saveOrderState(state);
    }

    const LAST_ACTION_KEY = 'jill_last_order_action_v1';

    function setLastAction(action) {
        try {
            localStorage.setItem(LAST_ACTION_KEY, JSON.stringify({ ...action, at: Date.now() }));
        } catch {}
    }

    function getLastAction() {
        try {
            return JSON.parse(localStorage.getItem(LAST_ACTION_KEY) || 'null');
        } catch {
            return null;
        }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // UNDO TOAST — "Gmail-style" undo banner
    // ═══════════════════════════════════════════════════════════════════════

    const UNDO_KEY = 'jill_orders_undo_v1';
    let undoTimer = null;

    function pushUndo(payload) {
        try { localStorage.setItem(UNDO_KEY, JSON.stringify(payload)); } catch {}
    }

    function popUndo() {
        try {
            const p = JSON.parse(localStorage.getItem(UNDO_KEY) || 'null');
            localStorage.removeItem(UNDO_KEY);
            return p;
        } catch {
            return null;
        }
    }

    function showUndoToast(message, onUndo) {
        const toast = document.getElementById('undo-toast');
        if (!toast) return;

        const text = toast.querySelector('[data-undo-text]');
        const btn = toast.querySelector('[data-undo-btn]');
        if (text) text.textContent = message;

        // Clear any existing timer
        if (undoTimer) clearTimeout(undoTimer);

        // Show
        toast.hidden = false;
        requestAnimationFrame(() => toast.classList.add('is-visible'));

        const doHide = () => {
            toast.classList.remove('is-visible');
            setTimeout(() => { toast.hidden = true; }, 280);
        };

        if (btn) {
            btn.onclick = (e) => {
                e.preventDefault();
                if (undoTimer) clearTimeout(undoTimer);
                onUndo?.();
                doHide();
            };
        }

        // Auto-dismiss after 6s
        undoTimer = setTimeout(doHide, 6000);
    }

    // ═══════════════════════════════════════════════════════════════════════
    // Orders list (from Wardrobe / email updates). No shipping info stored.
    const ORDERS_LIST_KEY = 'jill_orders_v2';

    function loadOrdersList() {
        try { return cleanOrdersList(JSON.parse(localStorage.getItem(ORDERS_LIST_KEY) || '[]')); }
        catch { return []; }
    }

    function saveOrdersList(list) {
        try { localStorage.setItem(ORDERS_LIST_KEY, JSON.stringify(cleanOrdersList(list))); }
        catch (e) { console.warn('Could not save orders list', e); }
    }


    function seedWardrobeOrdersIfEmpty() {
        const existing = loadOrdersList();
        if (Array.isArray(existing) && existing.length > 0) return;

        const now = Date.now();
        const seeded = [
            {
                id: 'jk-bundle-2026-01-19',
                kind: 'confirmed',
                active: true,
                brand: 'Jenni Kayne',
                item: 'Brentwood Blazer + Cashmere Cocoon Cardigan',
                size: '2 / XS',
                total: '$765.56',
                status: 'confirmed',
                product_ids: ['jenni-kayne-blazer', 'jenni-kayne-cocoon'],
                local_images: ['../wardrobe/images/jenni-kayne-blazer.jpg', '../wardrobe/images/jenni-kayne-cocoon.jpg'],
                updated_at: now,
            },
            {
                id: 'la-ligne-marin-2026-01-19',
                kind: 'confirmed',
                active: true,
                brand: 'La Ligne',
                item: 'Marin Stripe Sweater',
                size: 'XS',
                total: '$397.93',
                status: 'confirmed',
                product_ids: ['la-ligne-marin'],
                local_images: ['../wardrobe/images/la-ligne-marin.jpg'],
                updated_at: now,
            },
            {
                id: 'sezane-eli-scarf-2026-01-19',
                kind: 'confirmed',
                active: true,
                brand: 'Sézane',
                item: 'Eli Scarf (Navy) + FREE Mon Amour Totebag',
                size: '—',
                total: '$135.98',
                status: 'confirmed',
                product_ids: ['sezane-scarf'],
                local_images: ['../wardrobe/images/sezane-scarf.jpg'],
                updated_at: now,
            },
            {
                id: 'barbour-beadnell-2026-01-19',
                kind: 'confirmed',
                active: true,
                brand: 'Barbour',
                item: 'Cropped Beadnell Waxed Jacket',
                size: 'US 6',
                total: '$469.84',
                status: 'confirmed',
                product_ids: ['barbour-beadnell'],
                local_images: ['../wardrobe/images/barbour-beadnell.jpg'],
                updated_at: now,
            },
            {
                id: 'saint-james-minquidame-2026-01-19',
                kind: 'confirmed',
                active: true,
                brand: 'Saint James',
                item: 'Minquidame Breton Striped Shirt',
                size: '2',
                total: '$97.00',
                status: 'confirmed',
                product_ids: ['saint-james-breton'],
                local_images: ['../wardrobe/images/saint-james-breton.jpg'],
                updated_at: now,
            },
            {
                id: 'catbird-threadbare-2026-01-19',
                kind: 'confirmed',
                active: true,
                brand: 'Catbird',
                item: 'Threadbare Ring 14K Gold',
                size: '7',
                total: '$84.01',
                status: 'confirmed',
                product_ids: ['catbird-threadbare'],
                local_images: ['../wardrobe/images/catbird-threadbare.jpg'],
                updated_at: now,
            },
            {
                id: 'margaux-demi-custom-2026-01-19',
                kind: 'custom_pending',
                active: true,
                brand: 'Margaux',
                item: 'The Demi Ballet Flat (custom)',
                size: '38 (US 8) · Medium',
                total: '$325',
                status: 'contact submitted',
                product_ids: ['margaux-demi'],
                local_images: ['../wardrobe/images/margaux-demi.jpg'],
                details: {
                    color: 'Ivory Nappa',
                    lining: 'Light Blue',
                    monogram: 'JSH',
                },
                updated_at: now,
            },
            {
                id: 'ahlem-one-of-one-2026-01-19',
                kind: 'custom_pending',
                active: true,
                brand: 'Ahlem',
                item: 'One of One Bespoke Frames',
                size: '—',
                total: '~$650',
                status: 'consultation request drafted',
                product_ids: ['ahlem-custom'],
                local_images: ['../wardrobe/images/ahlem-custom.jpg'],
                details: {
                    program: 'One of One Custom',
                    craftsmanship: 'MOF-certified artisan',
                },
                updated_at: now,
            }
        ];

        saveOrdersList(seeded);
        setLastAction({ verb: 'Imported', name: 'Wardrobe orders', status: 'seeded' });

        // Badge: show count of active orders until opened (always clears on open)
        try {
            const b = loadBadges();
            b.orders = seeded.filter(o => o.active).length;
            saveBadges(b);
        } catch {}
    }


    const BADGE_KEY = 'jill_badges_v2';

    function loadBadges() {
        try { return cleanBadges(JSON.parse(localStorage.getItem(BADGE_KEY) || '{"favorites":0,"orders":0}')); }
        catch { return { favorites: 0, orders: 0 }; }
    }

    function saveBadges(b) {
        try { localStorage.setItem(BADGE_KEY, JSON.stringify(cleanBadges(b))); } catch {}
    }

    function bumpBadge(kind, by = 1) {
        const b = loadBadges();
        b[kind] = Math.max(0, (b[kind] || 0) + by);
        saveBadges(b);
        renderBadges();
    }

    function clearBadge(kind) {
        const b = loadBadges();
        b[kind] = 0;
        saveBadges(b);
        renderBadges();
    }

    function renderBadges() {
        const b = loadBadges();
        document.querySelectorAll('.nav-action__badge').forEach(el => {
            const kind = el.dataset.badge;
            const val = Number(b[kind] || 0);
            el.textContent = val > 9 ? '9+' : String(val);
            el.classList.toggle('is-visible', val > 0);
        });
    }

    // Drawers
    function openDrawer(kind) {
        const overlay = document.querySelector('.drawer-overlay');
        const drawer = document.getElementById(`drawer-${kind}`);
        if (!overlay || !drawer) return;

        overlay.hidden = false;
        drawer.classList.add('is-open');
        drawer.setAttribute('aria-hidden','false');
        document.body.style.overflow = 'hidden';

        if (kind === 'favorites') renderFavoritesDrawer();
        if (kind === 'orders') renderOrdersDrawer();

        // Always clear badges in localStorage when opened
        clearBadge(kind);
    }

    function closeDrawers() {
        const overlay = document.querySelector('.drawer-overlay');
        document.querySelectorAll('.drawer.is-open').forEach(d => {
            d.classList.remove('is-open');
            d.setAttribute('aria-hidden','true');
        });
        if (overlay) overlay.hidden = true;
        document.body.style.overflow = '';
    }



    // Product ID mappings between galleries (same product, different IDs)
    const PRODUCT_MAPPINGS = {
        'margaux-demi': 'margaux-demi', // Same in both
        'catbird-cygnet': 'catbird-threadbare' // Similar product type
    };

    let gallery = null;
    const useCommerceClient = typeof CommerceClient !== 'undefined';

    /**
     * Initialize commerce client integration
     */
    async function initCommerceIntegration() {
        if (!useCommerceClient) return;
        
        try {
            await CommerceClient.initialize();
            
            // Migrate old hearts to commerce client
            const oldEvening = cleanHeartIds(JSON.parse(localStorage.getItem(HEARTS_KEYS.evening) || '[]'));
            const oldWardrobe = cleanHeartIds(JSON.parse(localStorage.getItem(HEARTS_KEYS.wardrobe) || '[]'));
            const allOld = [...new Set([...oldEvening, ...oldWardrobe])];
            
            for (const productId of allOld) {
                if (!CommerceClient.isWishlisted(productId)) {
                    // Find product data
                    const product = gallery?.products?.find(p => p.id === productId);
                    if (!product) {
                        // `brand: 'Unknown'` wrote a fabricated brand into the
                        // wishlist that then rendered as if it were real. A
                        // heart whose product has left the gallery is skipped
                        // and named, not migrated as a fiction.
                        console.warn(`Commerce: skipping heart "${productId}" — no such product in this gallery`);
                        continue;
                    }
                    await CommerceClient.addToWishlist({
                        product_id: productId,
                        brand: product.brand,
                        name: product.name,
                        price: product.price,
                        source_gallery: 'evening',
                    });
                }
            }
            console.log('✅ Commerce integration initialized');
        } catch (e) {
            console.warn('Commerce integration failed:', e);
        }
    }

    /**
     * Get hearted items — uses CommerceClient or localStorage
     */
    function getHeartedItems() {
        if (useCommerceClient) {
            return new Set(CommerceClient.getWishlist());
        }
        
        try {
            const evening = cleanHeartIds(JSON.parse(localStorage.getItem(HEARTS_KEYS.evening) || '[]'));
            const wardrobe = cleanHeartIds(JSON.parse(localStorage.getItem(HEARTS_KEYS.wardrobe) || '[]'));
            
            // Merge both sets
            const allHearts = new Set([...evening]);
            
            // Map wardrobe hearts to evening IDs where applicable
            wardrobe.forEach(id => {
                if (PRODUCT_MAPPINGS[id]) {
                    allHearts.add(PRODUCT_MAPPINGS[id]);
                }
                allHearts.add(id);
            });
            
            return allHearts;
        } catch (e) {
            return new Set();
        }
    }

    /**
     * Save hearted item to storage + history
     */
    function saveHeartedItems(heartedSet) {
        // If using CommerceClient, it handles persistence
        if (useCommerceClient) return;
        
        try {
            const hearts = cleanHeartIds(Array.from(heartedSet));
            localStorage.setItem(HEARTS_KEYS.evening, JSON.stringify(hearts));

            // Also save to history with timestamp
            const history = cleanHeartsHistory(JSON.parse(localStorage.getItem(HEARTS_KEYS.history) || '[]'));
            history.push({
                gallery: 'evening',
                items: hearts,
                timestamp: Date.now()
            });
            if (history.length > 100) history.shift();
            localStorage.setItem(HEARTS_KEYS.history, JSON.stringify(history));
        } catch (e) {
            console.warn('Could not save hearts:', e);
        }
    }

    /**
     * Toggle heart on a product — uses CommerceClient or localStorage
     */
    async function toggleHeart(productId) {
        const product = gallery?.products?.find(p => p.id === productId);

        if (useCommerceClient) {
            // A heart can only originate from a rendered card, so a missing
            // product is a data bug. `brand: 'Unknown'` stored that bug as a
            // real-looking record in the wishlist and the drawer rendered it.
            if (!product) {
                console.error(`narnia: refusing to heart "${productId}" — no such product in gallery.json`);
                return getHeartedItems().has(productId);
            }
            const wasHearted = CommerceClient.isWishlisted(productId);
            await CommerceClient.toggleWishlist({
                product_id: productId,
                brand: product.brand,
                name: product.name,
                price: product.price,
                product_url: product.product_url,
                source_gallery: 'evening',
            });
            
            if (!wasHearted) {
                bumpBadge('favorites', 1);
                createHeartParticles(findCardByProductId(productId));
            }

            updateHeartButtons();
            updateStats();
            return !wasHearted;
        }

        // Fallback to localStorage
        const hearts = getHeartedItems();

        if (hearts.has(productId)) {
            hearts.delete(productId);
                } else {
            hearts.add(productId);
            bumpBadge('favorites', 1);
            createHeartParticles(findCardByProductId(productId));
        }
        
        saveHeartedItems(hearts);
        updateHeartButtons();
        updateStats();
        
        return hearts.has(productId);
    }

    /**
     * Update all heart button states
     */
    function updateHeartButtons() {
        const hearts = getHeartedItems();
        document.querySelectorAll('.heart-button').forEach(btn => {
            const productId = btn.dataset.productId;
            const isHearted = hearts.has(productId);
            
            btn.classList.toggle('hearted', isHearted);
            btn.innerHTML = isHearted ? '❤️' : '🤍';
            btn.setAttribute('aria-pressed', isHearted);
        });
    }

    // ═══════════════════════════════════════════════════════════════════════
    // MICRODELIGHTS — Heart celebration particles
    // ═══════════════════════════════════════════════════════════════════════

    function createHeartParticles(element) {
        if (!element) return;
        
        const rect = element.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        
        const particles = ['✨', '💫', '⭐', '💕'];
        
        for (let i = 0; i < 6; i++) {
            const particle = document.createElement('span');
            particle.className = 'heart-particle';
            particle.textContent = particles[Math.floor(Math.random() * particles.length)];
            particle.style.cssText = `
                position: fixed;
                left: ${x}px;
                top: ${y}px;
                font-size: 16px;
                pointer-events: none;
                z-index: 9999;
                opacity: 1;
                transform: translate(-50%, -50%);
                animation: particle-float 0.8s ease-out forwards;
                --dx: ${(Math.random() - 0.5) * 100}px;
                --dy: ${-30 - Math.random() * 60}px;
            `;
            document.body.appendChild(particle);
            
            setTimeout(() => particle.remove(), 800);
        }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // DATA & RENDERING
    // ═══════════════════════════════════════════════════════════════════════

    async function loadGallery() {
        try {
            const response = await fetch('./data/gallery.json');
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            gallery = await response.json();
            return gallery;
        } catch (error) {
            console.error('Failed to load gallery:', error);
            return null;
        }
    }

    function renderProductCard(product, index) {
        const hearts = getHeartedItems();
        const isHearted = hearts.has(product.id);
        const delay = index * 0.1;
        const idAttr = escapeHtml(product.id);
        const nameHtml = escapeHtml(product.name);
        const brandHtml = escapeHtml(product.brand);
        const makerHtml = escapeHtml(product.maker || '');
        const descHtml = escapeHtml(product.description || '');
        const priceHtml = escapeHtml(product.price_display || '');
        const materialHtml = product.material ? escapeHtml(product.material) : '';
        const badgeHtml = product.badge ? escapeHtml(product.badge) : '';
        const imgAttr = escapeHtml(product.local_image || '');
        const safeUrl = safeProductUrl(product.product_url);
        const currentStatus = escapeHtml(getItemStatus(product.id) || '');
        const statusLabel = escapeHtml(getItemStatus(product.id) || 'Just looking');
        const imageInner = `
                    <div class="product-card__image-container">
                        <img
                            src="./images/${imgAttr}"
                            alt="${nameHtml} by ${brandHtml}"
                            class="product-card__image"
                            loading="lazy"
                        >
                        <div class="product-card__shimmer"></div>
                        ${badgeHtml ? `<span class="product-card__badge">${badgeHtml}</span>` : ''}
                    </div>`;

        return `
            <article class="product-card" data-product-id="${idAttr}" style="--delay: ${delay}s">
                <button
                    class="heart-button ${isHearted ? 'hearted' : ''}"
                    type="button"
                    data-product-id="${idAttr}"
                    aria-label="Add ${nameHtml} to favorites"
                    aria-pressed="${isHearted}"
                >
                    ${isHearted ? '❤️' : '🤍'}
                </button>
                ${safeUrl
                    ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener" class="product-card__link" aria-label="View ${nameHtml} on ${brandHtml}">${imageInner}</a>`
                    : `<div class="product-card__link">${imageInner}</div>`}
                <div class="product-card__content">
                    <div class="product-card__header">
                        <span class="product-card__brand">${brandHtml}</span>
                        <span class="product-card__origin">${makerHtml}</span>
                    </div>
                    <h3 class="product-card__name">${nameHtml}</h3>
                    <p class="product-card__description">${descHtml}</p>
                    <footer class="product-card__footer">
                        <div class="product-card__status" data-status="${currentStatus}">
                          <button class="status-button" type="button" data-product-id="${idAttr}" aria-label="Set status for ${nameHtml}">
                            <span class="status-dot"></span>
                            <span class="status-label">${statusLabel}</span>
                          </button>
                          <div class="status-menu" role="menu" aria-hidden="true">
                            ${['wishlisted','considering','ordered','purchased','owned','returned','cancelled'].map(st => `
                              <button class="status-option" type="button" role="menuitem" data-status="${st}" data-product-id="${idAttr}">${st}</button>`).join('')}
                          </div>
                        </div>
                        <div class="product-card__price-container">
                            <span class="product-card__price">${priceHtml}</span>
                            ${materialHtml ? `<span class="product-card__material">${materialHtml}</span>` : ''}
                        </div>
                        ${safeUrl ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener" class="product-card__cta">
                            <span>View</span>
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <path d="M7 17L17 7M17 7H7M17 7V17"/>
                            </svg>
                        </a>` : ''}
                    </footer>
                </div>
            </article>
        `;
    }

    function renderGallery() {
        if (!gallery) return;

        const grids = {
            dresses: document.getElementById('dresses-grid'),
            pants: document.getElementById('pants-grid'),
            footwear: document.getElementById('footwear-grid'),
            accessories: document.getElementById('accessories-grid')
        };

        // Clear grids
        Object.values(grids).forEach(grid => {
            if (grid) grid.innerHTML = '';
        });

        // Count products per category for animation delays
        const categoryIndex = { dresses: 0, pants: 0, footwear: 0, accessories: 0 };

        // Populate grids
        gallery.products.forEach(product => {
            const grid = grids[product.category];
            if (grid) {
                grid.innerHTML += renderProductCard(product, categoryIndex[product.category]++);
            }
        });

        // Attach heart button listeners
        document.querySelectorAll('.heart-button').forEach(button => {
            button.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                toggleHeart(button.dataset.productId);
            });
        });

        // Add tilt effect to cards
        initCardTilt();
        
        // Update stats
        updateStats();
        
        // Trigger entrance animations
        requestAnimationFrame(() => {
            document.querySelectorAll('.product-card').forEach(card => {
                card.classList.add('visible');
            });
        });
    }

    function updateStats() {
        const totalEl = document.getElementById('total-investment');
        const countEl = document.getElementById('hearted-count');
        
        if (totalEl && gallery && gallery.products) {
            const total = gallery.products.reduce((sum, p) => sum + (p.price || 0), 0);
            animateNumber(totalEl, total, '$');
        }
        
        if (countEl) {
            const count = getHeartedItems().size;
            countEl.textContent = count;
        }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // ANIMATIONS & INTERACTIONS
    // ═══════════════════════════════════════════════════════════════════════

    function animateNumber(element, target, prefix = '') {
        const duration = 600;
        const startTime = performance.now();
        const startValue = parseInt(element.textContent.replace(/[^0-9]/g, '')) || 0;
        
        function update(currentTime) {
            const elapsed = currentTime - startTime;
            const progress = Math.min(elapsed / duration, 1);
            
            // Cubic ease-out
            const eased = 1 - Math.pow(1 - progress, 3);
            const current = Math.round(startValue + (target - startValue) * eased);
            
            element.textContent = `${prefix}${current.toLocaleString()}`;
            
            if (progress < 1) {
                requestAnimationFrame(update);
            }
        }
        
        requestAnimationFrame(update);
    }

    function initCardTilt() {
        const canTilt = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches && !document.documentElement.classList.contains('reduced-motion');
        if (!canTilt) return;

        document.querySelectorAll('.product-card').forEach(card => {
            card.addEventListener('mousemove', (e) => {
                const rect = card.getBoundingClientRect();
                const x = (e.clientX - rect.left) / rect.width;
                const y = (e.clientY - rect.top) / rect.height;
                
                const tiltX = (y - 0.5) * 3;
                const tiltY = (x - 0.5) * -3;
                
                card.style.transform = `
                    translateY(-12px) 
                    perspective(1000px) 
                    rotateX(${tiltX}deg) 
                    rotateY(${tiltY}deg)
                    scale(1.01)
                `;
                
                // Move shimmer
                const shimmer = card.querySelector('.product-card__shimmer');
                if (shimmer) {
                    shimmer.style.setProperty('--shimmer-x', `${x * 100}%`);
                    shimmer.style.setProperty('--shimmer-y', `${y * 100}%`);
                }
            });
            
            card.addEventListener('mouseleave', () => {
                card.style.transform = '';
            });
        });
    }

    function initScrollReveal() {
    const observer = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            if (entry.isIntersecting) {
                entry.target.classList.add('revealed');
            }
        });
        }, {
            threshold: 0.1,
            rootMargin: '0px 0px -50px 0px'
        });

        document.querySelectorAll('.collection-section, .philosophy-card').forEach(el => {
        observer.observe(el);
    });
    }

    function initSmoothScroll() {
        document.querySelectorAll('a[href^="#"]').forEach(link => {
            link.addEventListener('click', (e) => {
                const targetId = link.getAttribute('href');
                if (!targetId || targetId === '#' || !targetId.startsWith('#')) return;
                const target = document.querySelector(targetId);

                if (target) {
                    e.preventDefault();
                    const navHeight = 80;
                    const targetPosition = target.getBoundingClientRect().top + window.scrollY - navHeight;

                    window.scrollTo({
                        top: targetPosition,
                        behavior: 'smooth'
                    });
                }
            });
        });
    }

    function initNavHighlight() {
        const sections = document.querySelectorAll('.collection-section');
        const navLinks = document.querySelectorAll('.nav-links a');
        
        const observer = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    const id = entry.target.id;
                    navLinks.forEach(link => {
                        link.classList.toggle('active', link.getAttribute('href') === `#${id}`);
                    });
                }
            });
        }, {
            threshold: 0.3,
            rootMargin: '-20% 0px -60% 0px'
        });

        sections.forEach(section => observer.observe(section));
    }



    function initStatusControls() {
        // toggle menus
        document.querySelectorAll('.status-button').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const wrapper = btn.closest('.product-card__status');
                const menu = wrapper?.querySelector('.status-menu');
                if (!menu) return;

                const isOpen = menu.classList.contains('open');
                document.querySelectorAll('.status-menu.open').forEach(m => m.classList.remove('open'));
                menu.classList.toggle('open', !isOpen);
                menu.setAttribute('aria-hidden', isOpen ? 'true' : 'false');
            });
        });

        // select option
        document.querySelectorAll('.status-option').forEach(opt => {
            opt.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const productId = opt.dataset.productId;
                const status = opt.dataset.status;
                if (!productId || !status) return;

                setItemStatus(productId, status);
                if (['ordered','purchased','owned','returned'].includes(status)) bumpBadge('orders', 1);

                // Update UI in-place
                const card = findCardByProductId(productId);
                const wrapper = card?.querySelector('.product-card__status');
                if (wrapper) {
                    wrapper.dataset.status = status;
                    const label = wrapper.querySelector('.status-label');
                    if (label) label.textContent = status;
                    const menu = wrapper.querySelector('.status-menu');
                    if (menu) {
                        menu.classList.remove('open');
                        menu.setAttribute('aria-hidden','true');
                    }
                }
            });
        });

        // close on outside click
        document.addEventListener('click', () => {
            document.querySelectorAll('.status-menu.open').forEach(m => {
                m.classList.remove('open');
                m.setAttribute('aria-hidden','true');
            });
        });
    }

    

    function categorizeProducts(ids) {
        const byCat = { dresses: [], pants: [], footwear: [], accessories: [], other: [] };
        const productById = new Map((gallery?.products || []).map(p => [p.id, p]));
        ids.forEach(id => {
            const p = productById.get(id);
            const cat = p?.category || 'other';
            (byCat[cat] || byCat.other).push(p || { id, name: id, brand: '', price_display: '', local_image: '', category: 'other' });
        });
        return byCat;
    }

    function statusDot(status) {
        const map = {
            wishlisted: '#d4a574',
            considering: '#e8c49a',
            ordered: '#8aa7ff',
            purchased: '#7fd3b7',
            owned: '#59d38a',
            returned: '#ff8a8a',
            cancelled: '#c6a6ff',
        };
        return map[status] || 'rgba(255,255,255,0.22)';
    }

    function renderFavoritesDrawer() {
        const root = document.querySelector('[data-drawer-content="favorites"]');
        if (!root) return;
        const hearts = Array.from(getHeartedItems());
        const productById = new Map((gallery?.products || []).map(p => [p.id, p]));
        const inThisGallery = hearts.filter(id => productById.has(id));

        if (!inThisGallery.length) {
            root.innerHTML = `<div class="drawer-empty">No favorites yet. Tap ♥ on any piece — it syncs with your Wardrobe favorites.</div>`;
            return;
        }

        const cats = categorizeProducts(inThisGallery);
        const order = [ ['dresses','Dresses'], ['pants','Pants'], ['footwear','Footwear'], ['accessories','Accessories'], ['other','Other'] ];
        root.innerHTML = order.map(([key,label]) => {
            const items = cats[key];
            if (!items.length) return '';
            return `
              <section class="drawer__section">
                <div class="drawer__section-title">${label}</div>
                ${items.map(p => {
                    const st = getItemStatus(p.id) || '';
                    const safeUrl = safeProductUrl(p.product_url);
                    return `
                      <div class="drawer-item" data-product-id="${escapeHtml(p.id)}">
                        <img class="drawer-item__img" src="./images/${escapeHtml(p.local_image || '')}" alt="${escapeHtml(p.name)}">
                        <div>
                          <div class="drawer-item__name">${escapeHtml(p.name)}</div>
                          <div class="drawer-item__meta">${escapeHtml(p.brand)} · ${escapeHtml(p.price_display || '')}</div>
                        </div>
                        <div class="drawer-item__right">
                          <div class="drawer-pill"><span class="drawer-pill__dot" style="background:${statusDot(st)}"></span>${escapeHtml(st || 'Just looking')}</div>
                          ${safeUrl ? `<a class="product-card__cta" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener"><span>View</span><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M7 17L17 7M17 7H7M17 7V17"/></svg></a>` : ''}
                        </div>
                      </div>
                    `;
                }).join('')}
              </section>
            `;
        }).join('');
    }

    // ═══════════════════════════════════════════════════════════════════════
    // REAL ORDER DATA — From Jill's Wardrobe Update (January 19, 2026)
    // ═══════════════════════════════════════════════════════════════════════

    const JILL_ORDERS = {
        confirmed: [
            { brand: 'Jenni Kayne', item: 'Brentwood Blazer + Cashmere Cocoon Cardigan', size: '2 / XS', img: '../wardrobe/images/jenni-kayne-blazer.jpg' },
            { brand: 'La Ligne', item: 'Marin Stripe Sweater', size: 'XS', img: '../wardrobe/images/la-ligne-marin.jpg' },
            { brand: 'Sézane', item: 'Eli Scarf Navy', size: '—', img: '../wardrobe/images/sezane-scarf.jpg' },
            { brand: 'Barbour', item: 'Cropped Beadnell Waxed Jacket', size: 'US 6', img: '../wardrobe/images/barbour-beadnell.jpg' },
            { brand: 'Saint James', item: 'Minquidame Breton Striped Shirt', size: '2', img: '../wardrobe/images/saint-james-breton.jpg' },
            { brand: 'Catbird', item: 'Threadbare Ring 14K Gold', size: '7', img: '../wardrobe/images/catbird-threadbare.jpg' },
        ],
        pending_custom: [
            { 
                brand: 'Margaux', 
                item: 'The Demi Ballet Flat', 
                subtitle: 'Made to order',
                img: '../wardrobe/images/margaux-demi.jpg',
                specs: 'Ivory Nappa · Light Blue lining · JSH',
                status: 'Contact submitted'
            },
            { 
                brand: 'Ahlem', 
                item: 'One of One Bespoke Frames', 
                subtitle: 'French handcrafted',
                img: '../wardrobe/images/ahlem-custom.jpg',
                specs: 'MOF-certified artisan',
                status: 'Consultation drafted'
            },
        ]
    };

    function renderOrdersDrawer() {
        const root = document.querySelector('[data-drawer-content="orders"]');
        if (!root) return;

        // Confirmed order row - clean and elegant
        function confirmedRow(order) {
            return `
              <div class="order-card">
                <img class="order-card__img" src="${order.img}" alt="${order.item}">
                <div class="order-card__body">
                  <div class="order-card__brand">${order.brand}</div>
                  <div class="order-card__name">${order.item}</div>
                  <div class="order-card__size">Size ${order.size}</div>
                </div>
                <div class="order-card__status order-card__status--confirmed">✓</div>
              </div>
            `;
        }

        // Custom order row - with specs
        function customRow(order) {
            return `
              <div class="order-card order-card--custom">
                <img class="order-card__img" src="${order.img}" alt="${order.item}">
                <div class="order-card__body">
                  <div class="order-card__brand">${order.brand} <span class="order-card__status order-card__status--pending">${order.status}</span></div>
                  <div class="order-card__name">${order.item}</div>
                  <div class="order-card__subtitle">${order.subtitle}</div>
                  <div class="order-card__specs">${order.specs}</div>
                </div>
              </div>
            `;
        }

        root.innerHTML = `
          <section class="orders-group">
            <h3 class="orders-group__title">Confirmed</h3>
            <div class="orders-group__list">
              ${JILL_ORDERS.confirmed.map(confirmedRow).join('')}
            </div>
          </section>

          <section class="orders-group orders-group--custom">
            <h3 class="orders-group__title">Custom Orders</h3>
            <div class="orders-group__list">
              ${JILL_ORDERS.pending_custom.map(customRow).join('')}
            </div>
          </section>
        `;
    }


    // ═══════════════════════════════════════════════════════════════════════
    // INITIALIZATION
    // ═══════════════════════════════════════════════════════════════════════

    const boot = async () => {
        // Add particle animation keyframes
        const style = document.createElement('style');
        style.textContent = `
            @keyframes particle-float {
                0% {
                    opacity: 1;
                    transform: translate(-50%, -50%) scale(1);
                }
                100% {
                    opacity: 0;
                    transform: translate(calc(-50% + var(--dx)), calc(-50% + var(--dy))) scale(0.5);
                }
            }
        `;
        document.head.appendChild(style);
        
        // Load and render gallery
        gallery = await loadGallery();
        
        // Initialize commerce integration (after gallery loads for product data)
        await initCommerceIntegration();
        
        seedWardrobeOrdersIfEmpty();

        if (gallery) {
            renderGallery();
        }
        
        // Initialize interactions
        initScrollReveal();
        initSmoothScroll();
        initNavHighlight();
        initStatusControls();

        // Drawers + badges
        renderBadges();
        document.querySelectorAll('.nav-action').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                openDrawer(btn.dataset.panel);
            });
        });
        const overlay = document.querySelector('.drawer-overlay');
        if (overlay) overlay.addEventListener('click', closeDrawers);
        document.querySelectorAll('.drawer__close').forEach(b => b.addEventListener('click', closeDrawers));
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') closeDrawers();
        });

        // Log for debugging
        console.log('✨ The Evening Edit initialized');
        console.log('💕 Hearts:', Array.from(getHeartedItems()));
    
};

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
} else {
    // DOM already ready (script loaded late). Boot immediately.
    boot();
}


    // ═══════════════════════════════════════════════════════════════════════
    // REDUCED MOTION
    // ═══════════════════════════════════════════════════════════════════════

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        document.documentElement.classList.add('reduced-motion');
    }

    // Export for debugging
    window.eveningEdit = {
        getHeartedItems: () => Array.from(getHeartedItems()),
        toggleHeart,
        gallery: () => gallery
    };

})();
