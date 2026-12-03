/**
 * 📖 Kagami Art Gallery — Accessibility Module
 * 
 * Domain-wide large text setting via localStorage.
 * Include this script on any page to enable the feature.
 * 
 * Usage:
 *   <script src="accessibility.js"></script>
 * 
 * CSS required (add to your page):
 *   body.large-text { font-size: 22px; }
 *   (customize other selectors as needed)
 */

(function() {
    'use strict';

    const STORAGE_KEY = 'kagami_large_text';
    let fallbackLargeText = false;

    function readLargeTextPref() {
        try {
            return localStorage.getItem(STORAGE_KEY) === 'true';
        } catch {
            return fallbackLargeText;
        }
    }

    function writeLargeTextPref(enabled) {
        fallbackLargeText = Boolean(enabled);
        try {
            localStorage.setItem(STORAGE_KEY, String(fallbackLargeText));
        } catch {
            // Private browsing / disabled storage — keep in-memory state.
        }
    }

    function applyClasses(enabled) {
        const next = Boolean(enabled);
        if (document.documentElement) {
            document.documentElement.classList.toggle('large-text', next);
        }
        if (document.body) {
            document.body.classList.toggle('large-text', next);
        }
        const toggle = document.getElementById('font-toggle');
        if (toggle) {
            toggle.classList.toggle('large', next);
            toggle.title = next ? 'Normal text size' : 'Increase text size';
            toggle.setAttribute('aria-pressed', String(next));
        }
    }

    function dispatchFontSizeEvent(enabled) {
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
            window.dispatchEvent(new CustomEvent('kagami:fontsize', {
                detail: { large: Boolean(enabled) }
            }));
        }
    }

    // Apply large text immediately on page load (before DOMContentLoaded)
    // This prevents flash of small text
    const initialLarge = readLargeTextPref();
    fallbackLargeText = initialLarge;
    if (initialLarge && document.documentElement) {
        document.documentElement.classList.add('large-text');
    }

    function initAccessibilityDom() {
        const isLarge = readLargeTextPref();
        applyClasses(isLarge);

        // If there's a font toggle button, wire it up once
        const fontToggle = document.getElementById('font-toggle');
        if (fontToggle && !fontToggle.dataset?.kagamiAccessibilityBound) {
            if (fontToggle.dataset) {
                fontToggle.dataset.kagamiAccessibilityBound = 'true';
            }
            fontToggle.addEventListener('click', function() {
                const currentlyLarge = document.body
                    ? document.body.classList.contains('large-text')
                    : Boolean(document.documentElement && document.documentElement.classList.contains('large-text'));
                window.kagamiAccessibility.setLargeText(!currentlyLarge);
            });
        }
    }

    // Expose API for programmatic control
    window.kagamiAccessibility = {
        isLargeText: function() {
            return readLargeTextPref();
        },
        setLargeText: function(enabled) {
            const next = Boolean(enabled);
            writeLargeTextPref(next);
            applyClasses(next);
            dispatchFontSizeEvent(next);
        },
        toggle: function() {
            this.setLargeText(!this.isLargeText());
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initAccessibilityDom);
    } else {
        initAccessibilityDom();
    }
})();
