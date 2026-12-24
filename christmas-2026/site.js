import { DURATION } from '../lib/design-tokens.js';
import { initExperiments } from './experiments.js';

const gift = document.querySelector('.gift-reveal');
const notice = document.querySelector('[data-notice]');
let noticeTimer;

function announce(message) {
  if (!notice) return;
  clearTimeout(noticeTimer);
  notice.textContent = message;
  notice.hidden = false;
  noticeTimer = setTimeout(() => { notice.hidden = true; }, DURATION.breathing + DURATION.slower);
}

if (gift) {
  const heading = gift.querySelector('.gift-title');
  const seal = gift.querySelector('summary');
  const content = gift.querySelector('.gift-content');
  gift.addEventListener('toggle', () => {
    if (gift.open) {
      initExperiments(content);
      heading?.focus({ preventScroll: true });
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches && content.animate) {
        content.animate([{ opacity: 0, transform: 'translateY(12px)' }, { opacity: 1, transform: 'translateY(0)' }],
          { duration: DURATION.slower, easing: 'cubic-bezier(.16,1,.3,1)' });
      }
      gift.scrollIntoView({ behavior: 'instant', block: 'start' });
    }
  });
  document.querySelector('[data-wrap]')?.addEventListener('click', () => {
    gift.open = false;
    seal.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: 'instant' });
  });
  if (gift.open) initExperiments(content);
}

document.querySelectorAll('[data-copy]').forEach(button => {
  button.addEventListener('click', async () => {
    const url = button.dataset.copy;
    try {
      await navigator.clipboard.writeText(url);
      announce('Gift link copied. Ready to share.');
    } catch {
      const fallback = document.querySelector('[data-share-fallback]');
      if (fallback) {
        fallback.hidden = false;
        const input = fallback.querySelector('input');
        input.value = url;
        input.focus();
        input.select();
      }
      announce('Your gift link is shown below. Select it to copy.');
    }
  });
});

// CSS print hides a closed <details> subtree in some engines. Open it only
// for printing and restore the exact state afterwards.
let wasClosedBeforePrint = false;
window.addEventListener('beforeprint', () => {
  if (gift && !gift.open) {
    wasClosedBeforePrint = true;
    gift.open = true;
  }
});
window.addEventListener('afterprint', () => {
  if (gift && wasClosedBeforePrint) {
    gift.open = false;
    wasClosedBeforePrint = false;
  }
});
