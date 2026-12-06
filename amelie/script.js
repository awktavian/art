/**
 * Le Fabuleux Destin d'Amélie — Gallery Script
 * French cinema warmth meets Japanese artisan soul
 */

// === State ===
let galleryData = null;
let currentCategory = 'all';

// === DOM Ready ===
document.addEventListener('DOMContentLoaded', async () => {
    await loadGalleryData();
    initializeGallery();
    initializeNavigation();
    initializeModal();
    initializeScrollReveal();
    initializeParallax();
    initializeDoubleTapToHeart();
    initializeTouchFeedback();
});

// === Data Loading ===
async function loadGalleryData() {
    try {
        const response = await fetch('./data/gallery.json');
        if (!response || !response.ok) {
            throw new Error(`HTTP ${response ? response.status : 'unknown'}`);
        }
        const parsed = await response.json();
        const safeMeta = parsed && typeof parsed.meta === 'object' && parsed.meta !== null ? parsed.meta : {};
        const safeProducts = Array.isArray(parsed && parsed.products) ? parsed.products : [];
        const safeFormulas = Array.isArray(parsed && parsed.outfit_formulas) ? parsed.outfit_formulas : [];
        const safeCategories = Array.isArray(parsed && parsed.categories) ? parsed.categories : undefined;
        galleryData = {
            ...(parsed && typeof parsed === 'object' ? parsed : {}),
            meta: safeMeta,
            products: safeProducts,
            outfit_formulas: safeFormulas,
        };
        if (safeCategories === undefined) {
            delete galleryData.categories;
        }
        console.log('🎬 Loaded gallery:', galleryData.meta.name || 'Amélie');
        console.log(`   ${galleryData.products.length} products curated for ${galleryData.meta.recipient || 'gallery'}`);
    } catch (error) {
        console.error('Failed to load gallery data:', error);
        galleryData = { products: [], outfit_formulas: [], meta: {} };
    }
}

// === Gallery Initialization ===
function initializeGallery() {
    renderProducts();
    renderOutfitFormulas();
    renderLikedItems();
    initializeCardDelegation();
    updateFooterStats();
}

// === HTML Escaping (KGF-ART-RISK-15c570) ===
// gallery.json values are untrusted text: every field interpolated into
// innerHTML — including inside attributes — passes escapeHtml(), and a
// product_url is emitted only for an http:/https: URL. Escape & first.
function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Returns the URL only when it parses and is exactly http: or https:;
// anything else (javascript:, data:, protocol-relative, garbage) is null
// so no link/href is emitted at all — never an empty <a href="">.
function safeProductUrl(raw) {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    let parsed;
    try {
        parsed = new URL(raw);
    } catch {
        return null;
    }
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:')
        ? parsed.href
        : null;
}

// Reject path traversal, protocols, absolute paths, quotes/angle brackets, and control chars.
function safeLocalImagePath(raw) {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('/') || trimmed.startsWith('\\') || trimmed.includes(':')) return '';
    if (/[<>"'`\x00-\x1f]/.test(trimmed)) return '';
    const segments = trimmed.split(/[\\/]/);
    if (segments.some(seg => !seg || seg === '.' || seg === '..')) return '';
    return `./images/${trimmed}`;
}

function findGridByCategory(category) {
    const grids = document.querySelectorAll('.products-grid[data-category]');
    for (const grid of grids) {
        if (grid.dataset && grid.dataset.category === category) return grid;
    }
    if (typeof category === 'string' && /^[A-Za-z0-9_-]+$/.test(category)) {
        return document.querySelector(`.products-grid[data-category="${category}"]`);
    }
    return null;
}

function findCardsByProductId(productId) {
    return Array.from(document.querySelectorAll('.product-card[data-product-id]'))
        .filter(card => card.dataset && card.dataset.productId === productId);
}

let cardDelegationBound = false;
function initializeCardDelegation() {
    if (cardDelegationBound) return;
    cardDelegationBound = true;
    document.addEventListener('click', (e) => {
        const target = e && e.target && typeof e.target.closest === 'function' ? e.target : null;
        if (!target) return;
        const link = target.closest('.product-link');
        if (link) {
            e.stopPropagation();
            return;
        }
        const heartBtn = target.closest('.heart-btn');
        if (heartBtn) {
            e.stopPropagation();
            const card = heartBtn.closest('.product-card');
            if (card && card.dataset && card.dataset.productId) {
                toggleHeart(card.dataset.productId);
            }
            return;
        }
        const card = target.closest('.product-card');
        if (card && card.dataset && card.dataset.productId) {
            openProductModal(card.dataset.productId);
        }
    });
}

// === Product Rendering ===

// The category list is the content source's, not this file's.
// data/gallery.json carries `categories` (written by the curation pipeline,
// amelie/scripts/curate_amelie.py) and index.html declares one
// .products-grid per category. Until AMELIE-CATEGORY-SOURCE-1122
// renderProducts() carried a fourth copy of that list as a literal, so a
// category added to the data — or even one added to the page markup —
// rendered zero products and said nothing at all. Pinned by
// tests/unit/amelie-category-source.test.mjs.
function gridsByCategory() {
    return Array.from(document.querySelectorAll('.products-grid[data-category]'))
        .map(grid => grid.dataset && grid.dataset.category)
        .filter(Boolean);
}

function galleryCategories() {
    // The content source's order is authoritative; the page's own grids are
    // the fallback for a category the source does not list.
    const declared = Array.isArray(galleryData && galleryData.categories)
        ? galleryData.categories
        : [];

    const ordered = [];
    const seen = new Set();
    declared.concat(gridsByCategory()).forEach(category => {
        if (seen.has(category)) return;
        seen.add(category);
        ordered.push(category);
    });
    return ordered;
}

function renderProducts() {
    const products = (galleryData && Array.isArray(galleryData.products)) ? galleryData.products : [];

    galleryCategories().forEach(category => {
        const grid = findGridByCategory(category);
        if (!grid) return;

        const inCategory = products.filter(p => p.category === category);
        grid.innerHTML = inCategory.map(product => createProductCard(product)).join('');
    });

    // A product whose category has no grid cannot reach the page. The old
    // silent drop is the failure this replaces: say which pieces are stranded
    // instead of showing fewer garments than the collection holds.
    const gridCensus = new Set(gridsByCategory());
    const stranded = products.filter(p => !gridCensus.has(p.category));
    if (stranded.length) {
        console.warn(
            `amelie: ${stranded.length} of ${products.length} pieces have no category grid on the page and are not shown: ` +
            stranded.map(p => `${p.id} (${p.category})`).join(', ')
        );
    }
}

function createProductCard(product) {
    const isCenterpiece = Boolean(product.is_centerpiece);
    const isLiked = getLikedStatus(product.id) || Boolean(product.liked);
    const safeId = escapeHtml(product.id);
    const imagePath = safeLocalImagePath(product.local_image);

    const badgeHTML = product.badge
        ? `<span class="product-badge ${isLiked ? 'liked' : ''} ${isCenterpiece ? 'centerpiece-badge' : ''}">${escapeHtml(product.badge)}</span>`
        : '';

    const heartHTML = `<button type="button" class="heart-btn ${isLiked ? 'active' : ''}"
        aria-label="${isLiked ? 'Remove from favorites' : 'Add to favorites'}">
        <span class="heart-icon">${isLiked ? '❤️' : '🤍'}</span>
    </button>`;

    const imageHTML = imagePath
        ? `<img class="product-image" src="${escapeHtml(imagePath)}" alt="${escapeHtml(product.name)}" loading="lazy">`
        : `<div class="product-image placeholder-image">${getPlaceholderEmoji(product.category)}</div>`;

    // Direct link to product - clickable! Only for http:/https: URLs.
    const safeUrl = safeProductUrl(product.product_url);
    const productLink = safeUrl
        ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="product-link">Voir →</a>`
        : '';

    return `
        <article class="product-card ${isCenterpiece ? 'centerpiece' : ''} ${isLiked ? 'is-liked' : ''} reveal"
                 data-product-id="${safeId}">
            <div class="product-image-container">
                ${imageHTML}
                ${badgeHTML}
                ${heartHTML}
            </div>
            <div class="product-content">
                <span class="product-brand">${escapeHtml(product.brand)}</span>
                <h3 class="product-name">${escapeHtml(product.name)}</h3>
                <p class="product-description">${escapeHtml(product.description)}</p>
                <div class="product-footer">
                    <span class="product-price">${escapeHtml(product.price_display)}</span>
                    ${productLink}
                </div>
            </div>
        </article>
    `;
}

function getPlaceholderEmoji(category) {
    const emojiMap = {
        'les-pantalons': '👖',
        'le-style-parisien': '🇫🇷',
        'lartisanat-japonais': '🇯🇵',
        'les-accessoires': '✨'
    };
    return Object.prototype.hasOwnProperty.call(emojiMap, category) ? emojiMap[category] : '🎨';
}

// === Outfit Formulas ===
function renderOutfitFormulas() {
    const grid = document.querySelector('.formulas-grid');
    if (!grid || !galleryData || !Array.isArray(galleryData.outfit_formulas)) return;
    const products = Array.isArray(galleryData.products) ? galleryData.products : [];

    grid.innerHTML = galleryData.outfit_formulas.map(formula => `
        <article class="formula-card reveal">
            <h3 class="formula-name">${escapeHtml(formula.name)}</h3>
            <p class="formula-description">${escapeHtml(formula.description)}</p>
            <div class="formula-items">
                ${(Array.isArray(formula.products) ? formula.products : []).map(productId => {
                    const product = products.find(p => p.id === productId);
                    return product
                        ? `<span class="formula-item">${escapeHtml(product.name)}</span>`
                        : '';
                }).join('')}
            </div>
            <div class="formula-mood">✦ ${escapeHtml(formula.mood)}</div>
        </article>
    `).join('');
}

// === Liked Items ===
function renderLikedItems() {
    const grid = document.querySelector('.liked-grid');
    const section = document.querySelector('.liked-section');
    if (!grid || !section || !galleryData || !Array.isArray(galleryData.products)) return;

    const likedIds = getLikedItems();
    const likedProducts = galleryData.products.filter(p =>
        likedIds.includes(p.id) || p.liked
    );

    if (likedProducts.length === 0) {
        // Hide the section if no liked items
        section.style.display = 'none';
        grid.innerHTML = '';
        return;
    }

    // Show the section and render
    section.style.display = 'block';
    grid.innerHTML = likedProducts.map(product => createProductCard(product)).join('');

    // Re-run scroll reveal on new items
    const revealElements = grid.querySelectorAll('.reveal:not(.visible)');
    revealElements.forEach(el => el.classList.add('visible'));
}

// === Navigation ===
function initializeNavigation() {
    const navLinks = document.querySelectorAll('.nav-categories a');
    
    navLinks.forEach(link => {
        link.addEventListener('click', (e) => {
            e.preventDefault();
            const category = link.dataset.category;
            
            // Update active state
            navLinks.forEach(l => l.classList.remove('active'));
            link.classList.add('active');
            
            // Filter or scroll
            if (category === 'all') {
                document.querySelectorAll('.category-section').forEach(s => {
                    s.style.display = 'block';
                });
            } else if (category === 'liked') {
                // Scroll to liked section
                const likedSection = document.getElementById('liked-section');
                if (likedSection) {
                    likedSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }
            } else {
                const target = document.getElementById(category);
                if (target) {
                    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }
            }
        });
    });
    
    // Update nav on scroll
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

// === Modal ===
function initializeModal() {
    const modal = document.getElementById('product-modal');
    if (!modal) return;
    const backdrop = modal.querySelector('.modal-backdrop');
    const closeBtn = modal.querySelector('.modal-close');

    if (backdrop) backdrop.addEventListener('click', closeModal);
    if (closeBtn) closeBtn.addEventListener('click', closeModal);

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closeModal();
        // Arrow key navigation
        if (modal.classList.contains('active')) {
            if (e.key === 'ArrowRight') navigateModal(1);
            if (e.key === 'ArrowLeft') navigateModal(-1);
        }
    });

    // Initialize swipe for modal on mobile
    initializeModalSwipe();
}

function navigateModal(direction) {
    const products = (galleryData && Array.isArray(galleryData.products)) ? galleryData.products : [];
    if (products.length === 0) return;
    const modal = document.getElementById('product-modal');
    if (!modal || !modal.dataset) return;
    const currentId = modal.dataset.currentProductId;
    if (!currentId) return;

    const currentIndex = products.findIndex(p => p.id === currentId);
    if (currentIndex < 0) return;
    const step = Number.isFinite(direction) ? Math.trunc(direction) : 0;
    const len = products.length;
    const newIndex = ((currentIndex + step) % len + len) % len;
    openProductModal(products[newIndex].id);
}

function openProductModal(productId) {
    const products = (galleryData && Array.isArray(galleryData.products)) ? galleryData.products : [];
    const product = products.find(p => p.id === productId);
    if (!product) return;

    const modal = document.getElementById('product-modal');
    if (!modal) return;

    // Store current product ID for navigation
    modal.dataset.currentProductId = productId;

    // Populate modal
    const setText = (sel, val) => {
        const el = modal.querySelector(sel);
        if (el) el.textContent = val ?? '';
    };
    setText('.modal-brand', product.brand);
    setText('.modal-title', product.name);
    setText('.modal-description', product.description);
    setText('.modal-price', product.price_display);
    const modalLink = modal.querySelector('.modal-link');
    const safeUrl = safeProductUrl(product.product_url);
    if (modalLink) {
        if (safeUrl) {
            modalLink.href = safeUrl;
            modalLink.hidden = false;
        } else {
            modalLink.href = '';
            modalLink.removeAttribute('href');
            modalLink.hidden = true;
        }
    }

    // Image
    const imgContainer = modal.querySelector('.modal-image');
    const safeImg = safeLocalImagePath(product.local_image);
    if (imgContainer) {
        if (safeImg) {
            imgContainer.src = safeImg;
            imgContainer.alt = product.name || '';
        } else {
            imgContainer.src = '';
            imgContainer.alt = '';
        }
    }

    // Meta. 'Unknown' / 'N/A' rendered a fabricated VALUE for an absent field —
    // indistinguishable, on the page, from a maker actually named "Unknown".
    // An absent detail simply has no row. All 14 amelie products carry maker,
    // material and name today, so this only guards future data.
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
    setMeta('.modal-size', 'Size Required', product.size_required);

    // Badges
    const badgesContainer = modal.querySelector('.modal-badges');
    if (badgesContainer) {
        let badgesHTML = '';
        if (product.badge) {
            badgesHTML += `<span class="product-badge">${escapeHtml(product.badge)}</span>`;
        }
        if (product.liked) {
            badgesHTML += `<span class="product-badge liked">❤️ Jill's Pick</span>`;
        }
        badgesContainer.innerHTML = badgesHTML;
    }

    // Show modal
    modal.classList.add('active');
    if (document.body && document.body.style) {
        document.body.style.overflow = 'hidden';
    }
}

function closeModal() {
    const modal = document.getElementById('product-modal');
    if (modal) modal.classList.remove('active');
    if (document.body && document.body.style) {
        document.body.style.overflow = '';
    }
}

// === Scroll Reveal ===
function initializeScrollReveal() {
    const revealElements = document.querySelectorAll('.reveal');
    if (typeof IntersectionObserver !== 'function') {
        revealElements.forEach(el => el.classList.add('visible'));
        return;
    }

    const observer = new IntersectionObserver((entries) => {
        entries.forEach((entry, index) => {
            if (entry.isIntersecting) {
                // Stagger the animations
                setTimeout(() => {
                    entry.target.classList.add('visible');
                }, index * 50);
                observer.unobserve(entry.target);
            }
        });
    }, {
        threshold: 0.1,
        rootMargin: '0px 0px -50px 0px'
    });

    revealElements.forEach(el => observer.observe(el));
}

// === Parallax ===
function initializeParallax() {
    const hero = document.querySelector('.hero');
    if (!hero) return;
    if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        return;
    }
    const heroContent = hero.querySelector('.hero-content');

    window.addEventListener('scroll', () => {
        const heroHeight = hero.offsetHeight;
        if (!Number.isFinite(heroHeight) || heroHeight <= 0) return;
        const scrolled = Math.max(0, Number(window.pageYOffset) || 0);

        if (scrolled < heroHeight) {
            const ratio = Math.min(1, scrolled / heroHeight);
            const opacity = Math.max(0.5, Math.min(1, 1 - ratio * 0.5));
            const translateY = scrolled * 0.3;

            hero.style.opacity = opacity;
            if (heroContent && heroContent.style) {
                heroContent.style.transform = `translateY(${translateY}px)`;
            }
        }
    }, { passive: true });
}

// === Hearts Wishlist System with localStorage ===
const LIKED_STORAGE_KEY = 'amelie-liked-products';

// === STORAGE HELPERS (ART-H12) START ===
// Clean view of a liked-ids row: a polluted row (non-string entries, empty
// strings, duplicates) must not inflate the liked count or be re-saved
// verbatim by saveLikedItems(). Only non-empty string ids survive, in
// first-seen order.
function cleanLikedIds(raw) {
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
// === STORAGE HELPERS END ===

function getLikedItems() {
    try {
        const parsed = JSON.parse(localStorage.getItem(LIKED_STORAGE_KEY));
        return cleanLikedIds(parsed);
    } catch {
        return [];
    }
}

function saveLikedItems(likedIds) {
    try {
        localStorage.setItem(LIKED_STORAGE_KEY, JSON.stringify(cleanLikedIds(likedIds)));
    } catch {
        // Ignore storage errors (private mode / quota exceeded).
    }
}

function getLikedStatus(productId) {
    return getLikedItems().includes(productId);
}

function toggleHeart(productId) {
    const products = (galleryData && Array.isArray(galleryData.products)) ? galleryData.products : [];
    const product = products.find(p => p.id === productId);
    if (!product) return;

    const likedIds = getLikedItems();
    const isCurrentlyLiked = likedIds.includes(productId);

    if (isCurrentlyLiked) {
        // Remove from liked
        const index = likedIds.indexOf(productId);
        likedIds.splice(index, 1);
    } else {
        // Add to liked
        likedIds.push(productId);
    }

    saveLikedItems(likedIds);

    // Update UI with animation across all matching cards (category + liked grids)
    const matchingCards = findCardsByProductId(productId);
    matchingCards.forEach((card, idx) => {
        const heartBtn = card.querySelector('.heart-btn');
        const heartIcon = card.querySelector('.heart-icon');

        if (isCurrentlyLiked) {
            card.classList.remove('is-liked');
            if (heartBtn) {
                heartBtn.classList.remove('active');
                heartBtn.setAttribute('aria-label', 'Add to favorites');
            }
            if (heartIcon) heartIcon.textContent = '🤍';
        } else {
            card.classList.add('is-liked');
            if (heartBtn) {
                heartBtn.classList.add('active');
                heartBtn.setAttribute('aria-label', 'Remove from favorites');
                // Microdelight: Confetti burst animation once
                if (idx === 0) createHeartBurst(heartBtn);
            }
            if (heartIcon) heartIcon.textContent = '❤️';
        }
    });

    // Re-render liked section
    renderLikedItems();

    // Update footer count
    updateFooterStats();

    console.log(`${!isCurrentlyLiked ? '❤️' : '💔'} ${product.name}`);
}

// Microdelight: Heart burst animation
function createHeartBurst(element) {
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

// Update footer with dynamic stats
function updateFooterStats() {
    const footer = document.getElementById('footer-details');
    if (!footer || !galleryData) return;

    const totalProducts = galleryData.products.length;
    const likedCount = getLikedItems().length;

    footer.textContent = `${totalProducts} pieces • ${likedCount > 0 ? `${likedCount} ❤️ • ` : ''}Paris meets Tokyo • Sizing: Pants 6, Tops XS-S, Shoes US 8`;

    // Update nav hearts count
    updateNavHeartsCount();
}

// Update the hearts count in navigation
function updateNavHeartsCount() {
    const countEl = document.getElementById('nav-hearts-count');
    const linkEl = document.getElementById('nav-hearts-link');
    const likedCount = getLikedItems().length;

    if (countEl) {
        countEl.textContent = likedCount;
    }

    // Show/hide or highlight based on count
    if (linkEl) {
        if (likedCount > 0) {
            linkEl.classList.add('has-items');
        } else {
            linkEl.classList.remove('has-items');
        }
    }
}

// === Utility Functions ===
function debounce(func, wait) {
    let timeout;
    return function executedFunction(...args) {
        const later = () => {
            clearTimeout(timeout);
            func(...args);
        };
        clearTimeout(timeout);
        timeout = setTimeout(later, wait);
    };
}

// === Double-Tap to Heart (Mobile) ===
function initializeDoubleTapToHeart() {
    const DOUBLE_TAP_DELAY = 300; // ms
    let lastTapTime = 0;
    let lastTapTarget = null;

    // Use event delegation on the gallery container
    document.addEventListener('touchend', (e) => {
        const target = e && e.target && typeof e.target.closest === 'function' ? e.target : null;
        const card = target ? target.closest('.product-card') : null;
        if (!card) return;

        const currentTime = Date.now();
        const productId = card.dataset && card.dataset.productId;
        if (!productId) return;

        // Check for double tap on the same card
        if (lastTapTarget === productId && currentTime - lastTapTime < DOUBLE_TAP_DELAY) {
            // Double tap detected!
            e.preventDefault();
            e.stopPropagation();

            // Trigger heart with visual feedback
            toggleHeart(productId);

            // Show big heart animation on the image
            showDoubleTapHeart(card);

            // Reset
            lastTapTime = 0;
            lastTapTarget = null;
        } else {
            lastTapTime = currentTime;
            lastTapTarget = productId;
        }
    }, { passive: false });

    // Prevent context menu on long press (mobile)
    document.addEventListener('contextmenu', (e) => {
        const target = e && e.target && typeof e.target.closest === 'function' ? e.target : null;
        if (target && target.closest('.product-card')) {
            e.preventDefault();
        }
    });
}

// Big heart animation on double-tap (Instagram-style)
function showDoubleTapHeart(card) {
    const imageContainer = card.querySelector('.product-image-container');
    if (!imageContainer) return;

    // Create the big heart overlay
    const heartOverlay = document.createElement('div');
    heartOverlay.className = 'double-tap-heart';
    heartOverlay.textContent = '❤️';

    imageContainer.appendChild(heartOverlay);

    // Remove after animation
    setTimeout(() => heartOverlay.remove(), 1000);
}

// === Touch Feedback for Mobile ===
function initializeTouchFeedback() {
    // Add active state on touch
    document.addEventListener('touchstart', (e) => {
        const target = e && e.target && typeof e.target.closest === 'function' ? e.target : null;
        if (!target) return;
        const card = target.closest('.product-card');
        if (card) {
            card.classList.add('touch-active');
        }

        const link = target.closest('.product-link, .nav-categories a');
        if (link) {
            link.classList.add('touch-active');
        }
    }, { passive: true });

    document.addEventListener('touchend', () => {
        // Remove all touch-active classes
        document.querySelectorAll('.touch-active').forEach(el => {
            el.classList.remove('touch-active');
        });
    }, { passive: true });

    document.addEventListener('touchcancel', () => {
        document.querySelectorAll('.touch-active').forEach(el => {
            el.classList.remove('touch-active');
        });
    }, { passive: true });

    // Improve scroll performance
    document.addEventListener('touchmove', () => {
        document.querySelectorAll('.touch-active').forEach(el => {
            el.classList.remove('touch-active');
        });
    }, { passive: true });
}

// === Swipe Navigation for Modal (Mobile) ===
let touchStartX = 0;
let touchEndX = 0;

function initializeModalSwipe() {
    const modal = document.getElementById('product-modal');
    if (!modal) return;

    modal.addEventListener('touchstart', (e) => {
        const touch = e && e.changedTouches && e.changedTouches[0];
        if (!touch) return;
        touchStartX = touch.screenX;
    }, { passive: true });

    modal.addEventListener('touchend', (e) => {
        const touch = e && e.changedTouches && e.changedTouches[0];
        if (!touch) return;
        touchEndX = touch.screenX;
        handleModalSwipe();
    }, { passive: true });
}

function handleModalSwipe() {
    const swipeThreshold = 50;
    const diff = touchStartX - touchEndX;

    if (!Number.isFinite(diff) || Math.abs(diff) < swipeThreshold) return;

    navigateModal(diff > 0 ? 1 : -1);
}

// === Console Art ===
console.log(`
  ╔═══════════════════════════════════════════════╗
  ║                                               ║
  ║   Le Fabuleux Destin d'Amélie                 ║
  ║   ─────────────────────────────               ║
  ║                                               ║
  ║   French cinema warmth meets                  ║
  ║   Japanese artisan soul                       ║
  ║                                               ║
  ║   Pour Jill ❤️                                 ║
  ║                                               ║
  ║   📱 Double-tap to ❤️                          ║
  ║                                               ║
  ╚═══════════════════════════════════════════════╝
`);
