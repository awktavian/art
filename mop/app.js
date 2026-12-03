/**
 * Master of Puppets — Main Application
 * 
 * Audio player controls, keyboard shortcuts, scroll handling
 * 
 * h(x) ≥ 0
 */

(function() {
    'use strict';

    // =========================================================================
    // DOM ELEMENTS
    // =========================================================================
    
    const audio = document.getElementById('audio');
    const playBtn = document.getElementById('play-btn');
    const heroPlayBtn = document.getElementById('hero-play-btn');
    const progressBar = document.getElementById('progress-bar');
    const progressFill = document.getElementById('progress-fill');
    const timeDisplay = document.getElementById('time-display');
    const volumeSlider = document.getElementById('volume-slider');
    const volumeIcon = document.getElementById('volume-icon');
    const progressBarTop = document.getElementById('progress-bar-top');
    const movementDots = document.querySelectorAll('.movement-dot');
    const movements = document.querySelectorAll('.movement, .overture');
    const easterEggOverlay = document.getElementById('easter-egg-overlay');
    const mirrorSymbol = document.getElementById('mirror-easter-egg');

    if (!audio || !playBtn) {
        console.warn('App: Required elements not found');
        return;
    }

    // =========================================================================
    // STATE
    // =========================================================================
    
    const DURATION = 402; // 6:42 in seconds
    let isPlaying = false;
    let currentMovement = 0;

    function getDuration() {
        return Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : DURATION;
    }

    // =========================================================================
    // UTILITIES
    // =========================================================================

    function formatTime(seconds) {
        if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
        const mins = Math.floor(seconds / 60);
        const secs = Math.floor(seconds % 60);
        return `${mins}:${secs.toString().padStart(2, '0')}`;
    }

    function setPlayingUI(playing) {
        isPlaying = playing;
        playBtn.classList.toggle('playing', playing);
        playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    }

    // =========================================================================
    // PLAYBACK CONTROL
    // =========================================================================

    function togglePlay() {
        if (isPlaying) {
            audio.pause();
            setPlayingUI(false);
        } else {
            setPlayingUI(true);
            const playPromise = audio.play();
            if (playPromise && typeof playPromise.catch === 'function') {
                playPromise.catch(e => {
                    console.error('Audio play failed:', e);
                    setPlayingUI(false);
                });
            }
        }
    }

    audio.addEventListener('play', () => setPlayingUI(true));
    audio.addEventListener('pause', () => setPlayingUI(false));

    // Play button
    playBtn.addEventListener('click', togglePlay);

    // Hero play button
    if (heroPlayBtn) {
        heroPlayBtn.addEventListener('click', () => {
            if (!isPlaying) {
                togglePlay();
            }
            // Scroll to orchestra section
            const orchestraSection = document.getElementById('movement-3');
            if (orchestraSection) {
                orchestraSection.scrollIntoView({ behavior: 'smooth' });
            }
        });
    }

    // =========================================================================
    // PROGRESS BAR
    // =========================================================================

    function seekFromEvent(e) {
        const rect = progressBar.getBoundingClientRect();
        if (!(rect.width > 0)) return;
        const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const nextTime = pct * getDuration();
        if (Number.isFinite(nextTime)) {
            audio.currentTime = nextTime;
        }
    }

    if (progressBar) {
        progressBar.addEventListener('click', seekFromEvent);

        // Drag support
        let isDragging = false;

        progressBar.addEventListener('mousedown', (e) => {
            isDragging = true;
            seekFromEvent(e);
        });

        document.addEventListener('mousemove', (e) => {
            if (!isDragging) return;
            seekFromEvent(e);
        });

        document.addEventListener('mouseup', () => {
            isDragging = false;
        });
    }

    // =========================================================================
    // VOLUME CONTROL
    // =========================================================================

    function clampVolume(raw) {
        const num = Number(raw);
        if (!Number.isFinite(num)) return 1;
        return Math.max(0, Math.min(1, num));
    }

    if (volumeSlider) {
        volumeSlider.addEventListener('input', (e) => {
            const vol = clampVolume(Number(e.target.value) / 100);
            audio.volume = vol;
            updateVolumeIcon(vol, audio.muted);
        });
        audio.volume = clampVolume(Number(volumeSlider.value) / 100);
    }

    if (volumeIcon) {
        volumeIcon.addEventListener('click', () => {
            audio.muted = !audio.muted;
            updateVolumeIcon(audio.volume, audio.muted);
        });
    }

    function updateVolumeIcon(vol, muted) {
        if (!volumeIcon) return;
        if (muted || vol === 0) {
            volumeIcon.textContent = '🔇';
        } else if (vol < 0.5) {
            volumeIcon.textContent = '🔉';
        } else {
            volumeIcon.textContent = '🔊';
        }
    }

    // =========================================================================
    // AUDIO EVENTS
    // =========================================================================

    audio.addEventListener('timeupdate', () => {
        const dur = getDuration();
        const currentTimeSec = Number.isFinite(audio.currentTime) && audio.currentTime >= 0 ? audio.currentTime : 0;
        const progress = Math.max(0, Math.min(100, (currentTimeSec / dur) * 100));

        if (progressFill) {
            progressFill.style.width = `${progress}%`;
        }
        if (timeDisplay) {
            timeDisplay.textContent = `${formatTime(currentTimeSec)} / ${formatTime(dur)}`;
        }
    });

    audio.addEventListener('ended', () => {
        setPlayingUI(false);
        if (progressFill) progressFill.style.width = '0%';
    });

    audio.addEventListener('loadedmetadata', () => {
        const dur = getDuration();
        if (timeDisplay) {
            timeDisplay.textContent = `0:00 / ${formatTime(dur)}`;
        }
        playBtn.style.opacity = '1';
        console.log('✓ Audio metadata loaded:', formatTime(dur));
    });

    audio.addEventListener('canplaythrough', () => {
        console.log('✓ Audio ready to play');
    });

    audio.addEventListener('error', (e) => {
        console.error('✗ Audio error:', e);
        if (timeDisplay) timeDisplay.textContent = 'Audio load error';
    });

    // =========================================================================
    // KEYBOARD CONTROLS
    // =========================================================================

    document.addEventListener('keydown', (e) => {
        // Don't intercept if user is typing or holding modifier keys
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const t = e.target;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;

        const dur = getDuration();
        const cur = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;

        if (e.code === 'Space') {
            e.preventDefault();
            togglePlay();
        }
        if (e.code === 'ArrowRight') {
            e.preventDefault();
            audio.currentTime = Math.min(cur + 5, dur);
        }
        if (e.code === 'ArrowLeft') {
            e.preventDefault();
            audio.currentTime = Math.max(cur - 5, 0);
        }
        if (e.code === 'ArrowUp') {
            e.preventDefault();
            const newVol = clampVolume(audio.volume + 0.1);
            audio.volume = newVol;
            if (volumeSlider) volumeSlider.value = newVol * 100;
            updateVolumeIcon(newVol, audio.muted);
        }
        if (e.code === 'ArrowDown') {
            e.preventDefault();
            const newVol = clampVolume(audio.volume - 0.1);
            audio.volume = newVol;
            if (volumeSlider) volumeSlider.value = newVol * 100;
            updateVolumeIcon(newVol, audio.muted);
        }
        if (e.code === 'KeyM') {
            audio.muted = !audio.muted;
            updateVolumeIcon(audio.volume, audio.muted);
        }
    });

    // =========================================================================
    // SCROLL HANDLING
    // =========================================================================

    function updateScroll() {
        const scrollTop = window.pageYOffset || window.scrollY || 0;
        const docHeight = document.documentElement.scrollHeight - window.innerHeight;
        const progress = docHeight > 0 ? Math.max(0, Math.min(1, scrollTop / docHeight)) : 0;

        if (progressBarTop) {
            progressBarTop.style.width = `${progress * 100}%`;
        }

        // Update current movement
        let newMovement = 0;
        movements.forEach((m, i) => {
            const rect = m.getBoundingClientRect();
            if (rect.top < window.innerHeight * 0.5) {
                newMovement = i;
            }
        });

        if (newMovement !== currentMovement) {
            currentMovement = newMovement;
            movementDots.forEach((d, i) => {
                d.classList.toggle('active', i === currentMovement);
            });
        }
    }

    // Movement dot navigation
    movementDots.forEach((dot, i) => {
        dot.addEventListener('click', () => {
            if (movements[i]) {
                movements[i].scrollIntoView({ behavior: 'smooth' });
            }
        });
    });

    window.addEventListener('scroll', updateScroll, { passive: true });

    // =========================================================================
    // INTERSECTION OBSERVER FOR ANIMATIONS
    // =========================================================================

    const revealTargets = document.querySelectorAll('.movement, .technique-card, .instrument-section, .transformation-card');
    if (typeof IntersectionObserver === 'function') {
        const observerOptions = { threshold: 0.1, rootMargin: '0px 0px -10% 0px' };
        const observer = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    entry.target.classList.add('visible');
                }
            });
        }, observerOptions);

        revealTargets.forEach(el => observer.observe(el));
    } else {
        revealTargets.forEach(el => el.classList.add('visible'));
    }

    // =========================================================================
    // TITLE ANIMATION
    // =========================================================================
    
    const titleWords = document.querySelectorAll('.title-word');
    titleWords.forEach((word, i) => {
        word.style.animation = `title-emerge 1s ease-out ${0.3 + i * 0.15}s forwards`;
    });

    // =========================================================================
    // EASTER EGG
    // =========================================================================
    
    if (mirrorSymbol && easterEggOverlay) {
        const closeBtn = easterEggOverlay.querySelector('.easter-egg-close');

        function showEasterEgg() {
            easterEggOverlay.classList.add('active');
            easterEggOverlay.setAttribute('aria-hidden', 'false');
        }

        function hideEasterEgg() {
            easterEggOverlay.classList.remove('active');
            easterEggOverlay.setAttribute('aria-hidden', 'true');
        }

        mirrorSymbol.addEventListener('click', showEasterEgg);
        mirrorSymbol.addEventListener('keydown', (e) => {
            if (e.code === 'Enter' || e.code === 'Space') {
                e.preventDefault();
                showEasterEgg();
            }
        });

        if (closeBtn) {
            closeBtn.addEventListener('click', hideEasterEgg);
        }

        easterEggOverlay.addEventListener('click', (e) => {
            if (e.target === easterEggOverlay) {
                hideEasterEgg();
            }
        });

        document.addEventListener('keydown', (e) => {
            if (e.code === 'Escape' && easterEggOverlay.classList.contains('active')) {
                hideEasterEgg();
            }
        });
    }

    // =========================================================================
    // INIT
    // =========================================================================
    
    playBtn.style.opacity = '0.5';
    audio.load();
    updateScroll();

    console.log('🎼 Master of Puppets — A Fantasia');
    console.log('   Controls: Space (play/pause), ← → (scrub), ↑ ↓ (volume), M (mute)');
    console.log('   h(x) ≥ 0');

})();
