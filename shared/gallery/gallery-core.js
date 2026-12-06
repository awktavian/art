/**
 * Kagami Gallery Core — Unified Gallery System
 *
 * A shared component library for all Tim & Jill galleries.
 * Handles: data loading, rendering, hearts, navigation, modals, mobile interactions.
 *
 * Usage:
 *   import { KagamiGallery } from './shared/gallery/gallery-core.js';
 *   const gallery = new KagamiGallery({
 *     dataUrl: './data/gallery.json',
 *     storageKey: 'gallery-name-likes'
 *   });
 *   gallery.init();
 */

// === Configuration ===
const DEFAULT_CONFIG = {
    dataUrl: './data/gallery.json',
    imagesPath: './images/',
    storageKey: 'kagami-gallery-likes',
    doubleTapDelay: 300,
    animationDurations: {
        quick: 233,
        medium: 377,
        slow: 610
    },
    selectors: {
        gallery: '.gallery',
        productsGrid: '.products-grid',
        modal: '#product-modal',
        likedSection: '.liked-section',
        likedGrid: '.liked-grid',
        footerDetails: '#footer-details'
    }
};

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

// === KagamiGallery Class ===
class KagamiGallery {
    constructor(config = {}) {
        this.config = { ...DEFAULT_CONFIG, ...config };
        this.data = null;
        this.currentCategory = 'all';
        this.lastTapTime = 0;
        this.lastTapTarget = null;
    }

    // === Initialization ===
    async init() {
        await this.loadData();
        this.renderProducts();
        this.renderLikedItems();
        this.initializeHearts();
        this.initializeNavigation();
        this.initializeModal();
        this.initializeDoubleTap();
        this.initializeTouchFeedback();
        this.initializeScrollReveal();
        this.updateFooterStats();

        // `|| 'Unknown'` here hid a genuinely malformed gallery.json behind a
        // line that looked like a successful init. Say which field is missing.
        const meta = this.data?.meta;
        if (!meta?.name || !meta?.recipient) {
            console.error(
                `Kagami Gallery: ${this.config.dataUrl} is missing meta.` +
                  (!meta?.name ? 'name' : 'recipient') +
                  ' — the gallery rendered, but its identity is unset.'
            );
        }
        console.log(
            `🎨 Kagami Gallery initialized: ${meta?.name ?? '(meta.name missing)'} — ` +
              `${this.data?.products?.length ?? 0} products for ${meta?.recipient ?? '(meta.recipient missing)'}`
        );
    }

    // === Data Loading ===
    async loadData() {
        try {
            const response = await fetch(this.config.dataUrl);
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }
            const raw = await response.json();
            this.data = {
                meta: raw?.meta && typeof raw.meta === 'object' ? raw.meta : {},
                categories: Array.isArray(raw?.categories) ? raw.categories : [],
                products: Array.isArray(raw?.products) ? raw.products : []
            };
        } catch (error) {
            console.error('Failed to load gallery data:', error);
            this.data = { products: [], meta: {}, categories: [] };
        }
    }

    // === Rendering ===
    renderProducts() {
        const categories = this.data?.categories || [];
        const allGrids = Array.from(document.querySelectorAll(this.config.selectors.productsGrid));

        categories.forEach(category => {
            const grid = allGrids.find(el => el.dataset?.category === String(category))
                || document.querySelector(`${this.config.selectors.productsGrid}[data-category="${CSS?.escape ? CSS.escape(category) : category}"]`);
            if (!grid) return;

            const products = (this.data?.products || []).filter(p => p.category === category);
            grid.innerHTML = products.map(p => this.createProductCard(p)).join('');
        });
    }

    createProductCard(product) {
        const isLiked = this.getLikedStatus(product.id) || product.liked;
        const isCenterpiece = Boolean(product.is_centerpiece);
        const idAttr = escapeHtml(product.id);
        const nameHtml = escapeHtml(product.name);
        const brandHtml = escapeHtml(product.brand);
        const descHtml = escapeHtml(product.description || '');
        const priceHtml = escapeHtml(product.price_display || '');
        const imagePath = product.local_image
            ? `${this.config.imagesPath}${product.local_image}`
            : '';

        const badgeHTML = product.badge
            ? `<span class="product-badge ${isCenterpiece ? 'centerpiece-badge' : ''}">${escapeHtml(product.badge)}</span>`
            : '';

        const heartHTML = `
            <button class="heart-btn ${isLiked ? 'active' : ''}"
                type="button"
                data-action="heart"
                data-product-id="${idAttr}"
                aria-label="${isLiked ? 'Remove from favorites' : 'Add to favorites'}">
                <span class="heart-icon">${isLiked ? '❤️' : '🤍'}</span>
            </button>`;

        const imageHTML = imagePath
            ? `<img class="product-image" src="${escapeHtml(imagePath)}" alt="${nameHtml}" loading="lazy">`
            : `<div class="product-image placeholder-image">${this.getPlaceholderEmoji(product.category)}</div>`;

        const safeUrl = safeProductUrl(product.product_url);
        const productLink = safeUrl
            ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener" class="product-link">View →</a>`
            : '';

        return `
            <article class="product-card ${isCenterpiece ? 'centerpiece' : ''} ${isLiked ? 'is-liked' : ''} reveal"
                     data-product-id="${idAttr}">
                <div class="product-image-container">
                    ${imageHTML}
                    ${badgeHTML}
                    ${heartHTML}
                </div>
                <div class="product-content">
                    <span class="product-brand">${brandHtml}</span>
                    <h3 class="product-name">${nameHtml}</h3>
                    <p class="product-description">${descHtml}</p>
                    <div class="product-footer">
                        <span class="product-price">${priceHtml}</span>
                        ${productLink}
                    </div>
                </div>
            </article>
        `;
    }

    getPlaceholderEmoji(category) {
        const emojiMap = {
            'les-pantalons': '👖',
            'le-style-parisien': '🇫🇷',
            'lartisanat-japonais': '🇯🇵',
            'les-accessoires': '✨',
            'bottoms': '👖',
            'tops': '👕',
            'outerwear': '🧥',
            'footwear': '👟',
            'accessories': '✨',
            'knitwear': '🧶',
            'dresses': '👗'
        };
        return emojiMap[category] || '🎨';
    }

    // === Liked Items ===
    renderLikedItems() {
        const grid = document.querySelector(this.config.selectors.likedGrid);
        const section = document.querySelector(this.config.selectors.likedSection);
        if (!grid || !section) return;

        const likedIds = this.getLikedItems();
        const likedProducts = this.data.products.filter(p =>
            likedIds.includes(p.id) || p.liked
        );

        if (likedProducts.length === 0) {
            section.style.display = 'none';
            return;
        }

        section.style.display = 'block';
        grid.innerHTML = likedProducts.map(p => this.createProductCard(p)).join('');

        // Reveal animations
        grid.querySelectorAll('.reveal:not(.visible)').forEach(el => {
            el.classList.add('visible');
        });
    }

    // === Hearts / Likes System ===
    initializeHearts() {
        document.addEventListener('click', (e) => {
            const heartBtn = e.target.closest('.heart-btn');
            if (!heartBtn) return;
            e.preventDefault();
            e.stopPropagation();
            const productId = heartBtn.dataset.productId
                || heartBtn.closest('.product-card')?.dataset.productId;
            if (productId) {
                this.toggleHeart(productId);
            }
        });
    }

    // Clean view of the liked-ids store: a polluted row (non-string,
    // empty-string, or duplicate entries) must not inflate the liked
    // count or be re-saved verbatim by toggleHeart(). Only non-empty
    // string ids survive, in first-seen order.
    cleanLikedIds(ids) {
        if (!Array.isArray(ids)) return [];
        const seen = new Set();
        const out = [];
        for (const id of ids) {
            if (typeof id !== 'string' || id.length === 0 || seen.has(id)) continue;
            seen.add(id);
            out.push(id);
        }
        return out;
    }

    getLikedItems() {
        try {
            const parsed = JSON.parse(localStorage.getItem(this.config.storageKey));
            return this.cleanLikedIds(parsed);
        } catch {
            return [];
        }
    }

    saveLikedItems(likedIds) {
        try {
            localStorage.setItem(this.config.storageKey, JSON.stringify(this.cleanLikedIds(likedIds)));
        } catch (error) {
            console.warn('Could not save liked items:', error);
        }
    }

    getLikedStatus(productId) {
        return this.getLikedItems().includes(productId);
    }

    toggleHeart(productId) {
        const product = (this.data?.products || []).find(p => p.id === productId);
        if (!product) return;

        const likedIds = this.getLikedItems();
        const isCurrentlyLiked = likedIds.includes(productId);

        if (isCurrentlyLiked) {
            const index = likedIds.indexOf(productId);
            likedIds.splice(index, 1);
        } else {
            likedIds.push(productId);
        }

        this.saveLikedItems(likedIds);
        this.updateHeartUI(productId, !isCurrentlyLiked);
        this.renderLikedItems();
        this.updateFooterStats();

        console.log(`${!isCurrentlyLiked ? '❤️' : '💔'} ${product.name}`);
    }

    updateHeartUI(productId, isLiked) {
        // Update all cards with this product ID without raw CSS selector interpolation
        document.querySelectorAll('.product-card').forEach(card => {
            if (card.dataset?.productId !== String(productId)) return;
            const heartBtn = card.querySelector('.heart-btn');
            const heartIcon = card.querySelector('.heart-icon');

            if (isLiked) {
                card.classList.add('is-liked');
                heartBtn?.classList.add('active');
                if (heartIcon) heartIcon.textContent = '❤️';
                heartBtn?.setAttribute('aria-label', 'Remove from favorites');
                this.createHeartBurst(heartBtn);
            } else {
                card.classList.remove('is-liked');
                heartBtn?.classList.remove('active');
                if (heartIcon) heartIcon.textContent = '🤍';
                heartBtn?.setAttribute('aria-label', 'Add to favorites');
            }
        });
    }

    createHeartBurst(element) {
        if (!element || this.config.enableParticles === false) return;
        if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
            return;
        }
        if (typeof element.getBoundingClientRect !== 'function' || !document.body?.appendChild) return;
        const rect = element.getBoundingClientRect();
        const hearts = ['❤️', '💕', '💗', '💖', '✨'];

        for (let i = 0; i < 8; i++) {
            const heart = document.createElement('span');
            heart.className = 'heart-particle';
            heart.textContent = hearts[Math.floor(Math.random() * hearts.length)];
            heart.style.cssText = `
                position: fixed;
                left: ${rect.left + rect.width / 2}px;
                top: ${rect.top + rect.height / 2}px;
                font-size: 16px;
                pointer-events: none;
                z-index: 9999;
                animation: heartBurst 0.8s ease-out forwards;
                --angle: ${(i * 45) + (Math.random() * 20 - 10)}deg;
                --distance: ${40 + Math.random() * 30}px;
            `;
            document.body.appendChild(heart);
            setTimeout(() => heart.remove(), 800);
        }
    }

    // === Double-Tap to Heart ===
    initializeDoubleTap() {
        document.addEventListener('touchend', (e) => {
            const card = e.target.closest('.product-card');
            if (!card) return;

            // Don't trigger on heart button clicks
            if (e.target.closest('.heart-btn') || e.target.closest('.product-link')) return;

            const currentTime = Date.now();
            const productId = card.dataset.productId;

            if (this.lastTapTarget === productId &&
                currentTime - this.lastTapTime < this.config.doubleTapDelay) {
                e.preventDefault();
                e.stopPropagation();
                this.toggleHeart(productId);
                this.showDoubleTapHeart(card);
                this.lastTapTime = 0;
                this.lastTapTarget = null;
            } else {
                this.lastTapTime = currentTime;
                this.lastTapTarget = productId;
            }
        }, { passive: false });

        // Prevent context menu
        document.addEventListener('contextmenu', (e) => {
            if (e.target.closest('.product-card')) {
                e.preventDefault();
            }
        });
    }

    showDoubleTapHeart(card) {
        const container = card.querySelector('.product-image-container');
        if (!container) return;

        const heartOverlay = document.createElement('div');
        heartOverlay.className = 'double-tap-heart';
        heartOverlay.innerHTML = '❤️';
        container.appendChild(heartOverlay);
        setTimeout(() => heartOverlay.remove(), 1000);
    }

    // === Touch Feedback ===
    initializeTouchFeedback() {
        document.addEventListener('touchstart', (e) => {
            const card = e.target.closest('.product-card');
            if (card) card.classList.add('touch-active');

            const link = e.target.closest('.product-link, .nav-categories a');
            if (link) link.classList.add('touch-active');
        }, { passive: true });

        ['touchend', 'touchcancel', 'touchmove'].forEach(event => {
            document.addEventListener(event, () => {
                document.querySelectorAll('.touch-active').forEach(el => {
                    el.classList.remove('touch-active');
                });
            }, { passive: true });
        });
    }

    // === Navigation ===
    initializeNavigation() {
        const navLinks = document.querySelectorAll('.nav-categories a');

        navLinks.forEach(link => {
            link.addEventListener('click', (e) => {
                e.preventDefault();
                const category = link.dataset.category;

                navLinks.forEach(l => l.classList.remove('active'));
                link.classList.add('active');

                if (category === 'all') {
                    document.querySelectorAll('.category-section').forEach(s => {
                        s.style.display = 'block';
                    });
                } else {
                    const target = document.getElementById(category);
                    if (target) {
                        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    }
                }
            });
        });

        // Scroll spy
        if (typeof IntersectionObserver !== 'undefined') {
            const sections = document.querySelectorAll('.category-section');
            const observer = new IntersectionObserver((entries) => {
                entries.forEach(entry => {
                    if (entry.isIntersecting) {
                        const id = entry.target.id;
                        navLinks.forEach(link => {
                            link.classList.toggle('active', link.dataset.category === id);
                        });
                    }
                });
            }, { threshold: 0.3 });

            sections.forEach(section => observer.observe(section));
        }
    }

    // === Modal ===
    initializeModal() {
        const modal = document.querySelector(this.config.selectors.modal);
        if (!modal) return;

        // Click handlers
        modal.querySelector('.modal-backdrop')?.addEventListener('click', () => this.closeModal());
        modal.querySelector('.modal-close')?.addEventListener('click', () => this.closeModal());

        // Keyboard
        document.addEventListener('keydown', (e) => {
            if (!modal.classList.contains('active')) return;
            if (e.key === 'Escape') this.closeModal();
            if (e.key === 'ArrowRight') this.navigateModal(1);
            if (e.key === 'ArrowLeft') this.navigateModal(-1);
        });

        // Card click to open
        document.addEventListener('click', (e) => {
            const card = e.target.closest('.product-card');
            if (!card) return;
            if (e.target.closest('.heart-btn') || e.target.closest('.product-link')) return;
            this.openModal(card.dataset.productId);
        });

        // Mobile swipe
        let touchStartX = 0;
        modal.addEventListener('touchstart', (e) => {
            touchStartX = e.changedTouches[0].screenX;
        }, { passive: true });

        modal.addEventListener('touchend', (e) => {
            const diff = touchStartX - e.changedTouches[0].screenX;
            if (Math.abs(diff) > 50) {
                this.navigateModal(diff > 0 ? 1 : -1);
            }
        }, { passive: true });
    }

    openModal(productId) {
        const product = (this.data?.products || []).find(p => p.id === productId);
        const modal = document.querySelector(this.config.selectors.modal);
        if (!product || !modal) return;

        modal.dataset.currentProductId = productId;

        // Populate
        const setContent = (selector, content) => {
            const el = modal.querySelector(selector);
            if (el) el.textContent = content;
        };

        setContent('.modal-brand', product.brand || '');
        setContent('.modal-title', product.name || '');
        setContent('.modal-description', product.description || '');
        setContent('.modal-price', product.price_display || '');

        const link = modal.querySelector('.modal-link');
        if (link) {
            const safeUrl = safeProductUrl(product.product_url);
            if (safeUrl) {
                link.href = safeUrl;
                link.hidden = false;
            } else {
                link.removeAttribute('href');
                link.hidden = true;
            }
        }

        const img = modal.querySelector('.modal-image');
        if (img) {
            if (product.local_image) {
                img.src = `${this.config.imagesPath}${product.local_image}`;
                img.alt = product.name || '';
                img.hidden = false;
            } else {
                img.removeAttribute('src');
                img.alt = '';
                img.hidden = true;
            }
        }

        // Meta
        // 'N/A' rendered a fabricated VALUE for an absent field, which on the
        // page is indistinguishable from a real one. An absent detail has no row.
        const setMeta = (selector, label, value) => {
            const el = modal.querySelector(selector);
            if (!el) return;
            if (value === undefined || value === null || value === '') {
                el.innerHTML = '';
                el.hidden = true;
                return;
            }
            el.hidden = false;
            el.innerHTML = `<strong>${escapeHtml(label)}:</strong> ${escapeHtml(value)}`;
        };

        setMeta('.modal-maker', 'Maker', product.maker);
        setMeta('.modal-material', 'Material', product.material);
        setMeta('.modal-size', 'Size', product.size_required);

        modal.classList.add('active');
        document.body.style.overflow = 'hidden';
    }

    closeModal() {
        const modal = document.querySelector(this.config.selectors.modal);
        modal?.classList.remove('active');
        document.body.style.overflow = '';
    }

    navigateModal(direction) {
        const modal = document.querySelector(this.config.selectors.modal);
        const currentId = modal?.dataset.currentProductId;
        const products = this.data?.products || [];
        if (!currentId || products.length === 0) return;

        const currentIndex = products.findIndex(p => p.id === currentId);
        if (currentIndex === -1) return;

        const len = products.length;
        const newIndex = ((currentIndex + direction) % len + len) % len;
        this.openModal(products[newIndex].id);
    }

    // === Scroll Reveal ===
    initializeScrollReveal() {
        if (typeof IntersectionObserver === 'undefined') return;
        const observer = new IntersectionObserver((entries) => {
            entries.forEach((entry, index) => {
                if (entry.isIntersecting) {
                    setTimeout(() => {
                        entry.target.classList.add('visible');
                    }, index * 50);
                    observer.unobserve(entry.target);
                }
            });
        }, { threshold: 0.1, rootMargin: '0px 0px -50px 0px' });

        document.querySelectorAll('.reveal').forEach(el => observer.observe(el));
    }

    // === Footer Stats ===
    updateFooterStats() {
        const footer = document.querySelector(this.config.selectors.footerDetails);
        if (!footer || !this.data) return;

        const total = (this.data.products || []).length;
        const liked = this.getLikedItems().length;
        const recipient = this.data.meta?.recipient || 'You';

        const likedText = liked > 0 ? ` • ${liked} ❤️` : '';
        footer.textContent = `${total} pieces${likedText} • Curated for ${recipient}`;
    }
}

// === Export ===
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { KagamiGallery, DEFAULT_CONFIG, escapeHtml, safeProductUrl };
}

// Global export for non-module usage
if (typeof window !== 'undefined') {
    window.KagamiGallery = KagamiGallery;
}
