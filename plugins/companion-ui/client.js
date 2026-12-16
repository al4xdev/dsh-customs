window.__ModuleLoader__.load({
  id: 'alex-companion-ui',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    const React = require('react');
    const ReactDOM = require('react-dom');
    const h = React.createElement;
    const { useState, useEffect, useRef, useMemo, useCallback } = React;

    const COMPANION_CWD = '/home/alex/git/my/dsh-companion-workspace';
    const MAID_THINKING = [
      ['00.png', 220], ['01.png', 220], ['02.png', 260], ['03.png', 260], ['04.png', 260],
      ['05.png', 300], ['06.png', 170], ['07.png', 170], ['08.png', 170], ['09.png', 170],
      ['10.png', 170], ['11.png', 170], ['12.png', 90], ['13.png', 110], ['14.png', 200],
      ['15.png', 200], ['16.png', 260],
    ];
    const MAID_TYPING = [
      ['00.png', 150], ['01.png', 170], ['02.png', 150], ['03.png', 170], ['04.png', 150],
      ['05.png', 170], ['06.png', 210], ['07.png', 150], ['08.png', 170], ['09.png', 150],
      ['10.png', 170], ['11.png', 150], ['12.png', 170], ['13.png', 210],
    ];
    const preloadedMaid = new Set();
    function preloadMaidSet(kind, frames) {
      if (preloadedMaid.has(kind)) return;
      preloadedMaid.add(kind);
      for (const [file] of frames) {
        const img = new Image();
        img.src = `plugins/alex-companion-ui/assets/maid/${kind}/${file}`;
      }
    }

    function MaidAvatar({ active }) {
      const [tapPlaying, setTapPlaying] = useState(false);
      const [frameSrc, setFrameSrc] = useState('plugins/alex-companion-ui/assets/maid/thinking/00.png');

      useEffect(() => {
        const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (reduced || (!active && !tapPlaying)) {
          setFrameSrc('plugins/alex-companion-ui/assets/maid/thinking/00.png');
          return;
        }
        const kind = active ? 'typing' : 'thinking';
        const frames = active ? MAID_TYPING : MAID_THINKING;
        preloadMaidSet(kind, frames);
        let idx = 0;
        let timer = 0;
        let cancelled = false;

        const step = () => {
          if (cancelled) return;
          const [file, dur] = frames[idx];
          setFrameSrc(`plugins/alex-companion-ui/assets/maid/${kind}/${file}`);
          timer = setTimeout(() => {
            if (cancelled) return;
            idx += 1;
            if (idx >= frames.length) {
              if (active) {
                idx = 0;
                step();
              } else {
                setTapPlaying(false);
                setFrameSrc('plugins/alex-companion-ui/assets/maid/thinking/00.png');
              }
            } else {
              step();
            }
          }, dur);
        };
        step();
        return () => {
          cancelled = true;
          clearTimeout(timer);
        };
      }, [active, tapPlaying]);

      return h('button', {
        type: 'button',
        className: `se-orb ${active ? 'is-live' : ''}`,
        onClick: () => { if (!active) setTapPlaying(true); },
        'aria-label': active ? 'Companion active' : 'Animate Maid',
      },
        h('img', {
          className: 'se-maid-avatar',
          src: frameSrc,
          alt: '',
          draggable: false,
        })
      );
    }
    const MAX_PULL = 108;
    const RESISTANCE = 0.55;
    const RELEASE_MS = 460;
    const RELEASE_EASING = 'cubic-bezier(.17,.89,.32,1.28)';
    const FLING_WINDOW_MS = 900;
    const FLING_MIN_VELOCITY = 0.16;
    const SWIPE_CLOSE_PX = 96;
    const SWIPE_VELOCITY = 0.55;

    const SE_PALETTE = {
      bgDeep: '#080B0F',
      bgSurface: '#10161D',
      bgSurfaceHigh: '#18212C',
      bgCard: '#131A23',
      bgCardHover: '#1A2431',
      accent: '#FF6A1A',
      accentHover: '#FF7E38',
      accentSoft: '#FF9B5E',
      accentDim: 'rgba(255, 106, 26, 0.16)',
      onAccent: '#1A0A02',
      cyan: '#38C6F4',
      cyanDim: 'rgba(56, 198, 244, 0.14)',
      green: '#3DDC84',
      greenDim: 'rgba(61, 220, 132, 0.16)',
      amber: '#FBBF24',
      rose: '#FB7185',
      text: '#F3F6FA',
      textSecondary: '#B3C0D1',
      muted: '#8293A8',
      borderL1: 'rgba(148, 168, 192, 0.12)',
      borderL2: 'rgba(148, 168, 192, 0.20)',
      borderL3: 'rgba(148, 168, 192, 0.30)',
    };

    const modePair = (v) => ({ light: v, dark: v });

    const DSH_TOKEN_OVERRIDES = {
      '--dsw-alias-bg-base': modePair(SE_PALETTE.bgDeep),
      '--dsw-alias-bg-layer-1': modePair(SE_PALETTE.bgSurface),
      '--dsw-alias-bg-layer-2': modePair(SE_PALETTE.bgSurfaceHigh),
      '--dsw-alias-bg-layer-3': modePair('#1F2B38'),
      '--dsw-alias-bg-overlay': modePair('rgba(16, 22, 29, 0.96)'),
      '--dsw-alias-card-fill': modePair(SE_PALETTE.bgCard),
      '--dsw-alias-card-fill-hover': modePair(SE_PALETTE.bgCardHover),
      '--dsw-alias-card-tile-fill': modePair(SE_PALETTE.bgSurfaceHigh),
      '--dsw-alias-settings-card-fill': modePair(SE_PALETTE.bgCard),
      '--dsw-alias-settings-card-stroke': modePair(SE_PALETTE.borderL2),
      '--dsw-alias-border-l1': modePair(SE_PALETTE.borderL1),
      '--dsw-alias-border-l2': modePair(SE_PALETTE.borderL2),
      '--dsw-alias-border-l3': modePair(SE_PALETTE.borderL3),
      '--dsw-alias-border-selected': modePair(SE_PALETTE.accent),
      '--dsw-alias-brand-primary': modePair(SE_PALETTE.accent),
      '--dsw-alias-brand-text': modePair(SE_PALETTE.accentSoft),
      '--dsw-alias-button-primary-fill': modePair(SE_PALETTE.accent),
      '--dsw-alias-button-primary-hover': modePair(SE_PALETTE.accentHover),
      '--dsw-alias-button-primary-dimmed': modePair(SE_PALETTE.accentDim),
      '--dsw-alias-button-elevated-fill': modePair(SE_PALETTE.bgSurfaceHigh),
      '--dsw-alias-button-floating-fill': modePair(SE_PALETTE.bgSurfaceHigh),
      '--dsw-alias-button-floating-hover': modePair('#222E3D'),
      '--dsw-alias-label-primary': modePair(SE_PALETTE.text),
      '--dsw-alias-label-secondary': modePair(SE_PALETTE.textSecondary),
      '--dsw-alias-label-tertiary': modePair(SE_PALETTE.muted),
      '--dsw-alias-label-caption': modePair(SE_PALETTE.muted),
      '--dsw-alias-label-on-color': modePair(SE_PALETTE.onAccent),
      '--dsw-alias-link': modePair(SE_PALETTE.cyan),
      '--dsw-alias-markdown-code-block': modePair('#0C1117'),
      '--dsw-alias-markdown-code-block-banner': modePair('#141C26'),
      '--dsw-alias-markdown-inline-code': modePair('rgba(56, 198, 244, 0.14)'),
      '--dsw-alias-interactive-bg-hover': modePair('rgba(255, 106, 26, 0.10)'),
      '--dsw-alias-interactive-bg-hover-accent': modePair('rgba(255, 106, 26, 0.18)'),
      '--dsw-alias-interactive-bg-active': modePair('rgba(255, 106, 26, 0.22)'),
      '--dsw-alias-state-business-primary': modePair(SE_PALETTE.cyan),
      '--dsw-alias-state-done-primary': modePair(SE_PALETTE.green),
      '--dsw-alias-state-success-primary': modePair(SE_PALETTE.green),
      '--dsw-alias-state-warn-primary': modePair(SE_PALETTE.amber),
      '--dsw-alias-state-error-primary': modePair(SE_PALETTE.rose),
      '--dsw-alias-trajectory-accent': modePair(SE_PALETTE.accent),
      '--dsw-alias-turn-trigger-bg': modePair(SE_PALETTE.bgSurface),
      '--dsw-alias-turn-trigger-bg-hover': modePair(SE_PALETTE.bgSurfaceHigh),
      '--dsw-alias-toast-bg': modePair('#17202B'),
      '--dsw-alias-toast-label': modePair(SE_PALETTE.text),
      '--dsw-alias-toast-action': modePair(SE_PALETTE.accentSoft),
    };

    function damp(raw) {
      const magnitude = Math.abs(raw) * RESISTANCE;
      const eased = MAX_PULL * (1 - Math.exp(-magnitude / MAX_PULL));
      return Math.sign(raw) * eased;
    }

    function attachRipple(container) {
      if (!container) return () => {};
      const onPointerDown = (e) => {
        const btn = e.target && e.target.closest ? e.target.closest('.se-ripple-surface') : null;
        if (!btn || btn.disabled) return;
        const rect = btn.getBoundingClientRect();
        const span = document.createElement('span');
        span.className = 'se-ripple-span';
        const diameter = Math.max(rect.width, rect.height);
        span.style.width = span.style.height = `${diameter}px`;
        span.style.left = `${e.clientX - rect.left - diameter / 2}px`;
        span.style.top = `${e.clientY - rect.top - diameter / 2}px`;
        btn.appendChild(span);
        span.addEventListener('animationend', () => span.remove(), { once: true });
      };
      container.addEventListener('pointerdown', onPointerDown);
      return () => container.removeEventListener('pointerdown', onPointerDown);
    }

    function attachRubberBand(scrollEl, targetSelector = '.se-home-header, .se-hero, .se-search-wrap, .se-filter-row, .se-session-card') {
      if (!scrollEl || !('ontouchstart' in window)) return () => {};
      if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {};
      let startY = 0;
      let offset = 0;
      let active = false;
      let edge = 0;
      let lastY = 0;
      let lastAt = 0;
      let velocityY = 0;
      let pendingFling = null;
      let releaseTimer = null;
      let flingAnimation = null;
      let visualTargets = [];

      const atTop = () => scrollEl.scrollTop <= 0;
      const atBottom = () => Math.ceil(scrollEl.scrollTop + scrollEl.clientHeight) >= scrollEl.scrollHeight - 1;

      const captureTargets = () => {
        const rectScroll = scrollEl.getBoundingClientRect();
        const candidates = [...scrollEl.querySelectorAll(targetSelector)];
        visualTargets = candidates.filter((t) => {
          const r = t.getBoundingClientRect();
          return r.bottom > rectScroll.top - 2 && r.top < rectScroll.bottom + 2;
        });
        if (!visualTargets.length) visualTargets = [scrollEl];
        visualTargets.forEach((t) => { t.style.transition = 'none'; });
      };

      const paintTargets = (val) => {
        const tf = `translateY(${val.toFixed(2)}px)`;
        visualTargets.forEach((t) => { t.style.transform = tf; });
      };

      const clearTargets = (instant = false) => {
        visualTargets.forEach((t) => {
          t.style.transition = instant ? 'none' : '';
          t.style.transform = '';
        });
        visualTargets = [];
      };

      const reset = (instant) => {
        if (releaseTimer) { clearTimeout(releaseTimer); releaseTimer = null; }
        pendingFling = null;
        if (flingAnimation) { flingAnimation.cancel(); flingAnimation = null; }
        active = false;
        edge = 0;
        offset = 0;
        clearTargets(instant);
      };

      const animateFling = (amp) => {
        if (!scrollEl.animate) return;
        if (flingAnimation) flingAnimation.cancel();
        captureTargets();
        const animations = visualTargets.map((t) => t.animate([
          { transform: 'translateY(0)' },
          { transform: `translateY(${amp.toFixed(2)}px)`, offset: 0.3 },
          { transform: `translateY(${(-amp * 0.07).toFixed(2)}px)`, offset: 0.72 },
          { transform: 'translateY(0)' },
        ], {
          duration: 520,
          easing: 'cubic-bezier(.2,.78,.28,1)',
        }));
        flingAnimation = {
          cancel: () => animations.forEach((a) => a.cancel()),
          finished: Promise.allSettled(animations.map((a) => a.finished)),
        };
        flingAnimation.finished.finally(() => {
          flingAnimation = null;
          clearTargets();
        });
      };

      const onScroll = () => {
        const fling = pendingFling;
        if (!fling) return;
        if (performance.now() > fling.expiresAt) { pendingFling = null; return; }
        const towardsTop = fling.velocityY > 0 && atTop();
        const towardsBottom = fling.velocityY < 0 && atBottom();
        if (!towardsTop && !towardsBottom) return;
        pendingFling = null;
        const amplitude = Math.min(74, Math.max(22, Math.abs(fling.velocityY) * 52));
        animateFling(towardsTop ? amplitude : -amplitude);
      };

      const onStart = (e) => {
        if (e.touches.length !== 1) return;
        const now = performance.now();
        const y = e.touches[0].clientY;
        pendingFling = null;
        if (flingAnimation) { flingAnimation.cancel(); flingAnimation = null; }
        clearTargets(true);
        startY = y;
        lastY = y;
        lastAt = now;
        velocityY = 0;
        active = false;
        edge = 0;
      };

      const onMove = (e) => {
        if (e.touches.length !== 1) return;
        const y = e.touches[0].clientY;
        const now = performance.now();
        const dt = Math.max(1, now - lastAt);
        velocityY = ((y - lastY) / dt) * 0.72 + velocityY * 0.28;
        lastY = y;
        lastAt = now;
        const dy = y - startY;
        if (!active) {
          if (dy > 0 && atTop()) edge = 1;
          else if (dy < 0 && atBottom()) edge = -1;
          else return;
          startY = y;
          active = true;
          captureTargets();
          return;
        }
        const raw = y - startY;
        if ((edge === 1 && raw <= 0) || (edge === -1 && raw >= 0)) {
          reset(true);
          startY = y;
          return;
        }
        if (e.cancelable) e.preventDefault();
        offset = damp(raw);
        paintTargets(offset);
      };

      const onEnd = () => {
        if (!active) {
          if (Math.abs(velocityY) >= FLING_MIN_VELOCITY) {
            pendingFling = { velocityY, expiresAt: performance.now() + FLING_WINDOW_MS };
            onScroll();
          }
          return;
        }
        active = false;
        edge = 0;
        offset = 0;
        visualTargets.forEach((t) => {
          t.style.transition = `transform ${RELEASE_MS}ms ${RELEASE_EASING}`;
          t.style.transform = '';
        });
        if (releaseTimer) clearTimeout(releaseTimer);
        releaseTimer = setTimeout(() => {
          releaseTimer = null;
          clearTargets();
        }, RELEASE_MS + 30);
      };

      scrollEl.addEventListener('touchstart', onStart, { passive: true });
      scrollEl.addEventListener('touchmove', onMove, { passive: false });
      scrollEl.addEventListener('touchend', onEnd, { passive: true });
      scrollEl.addEventListener('touchcancel', onEnd, { passive: true });
      scrollEl.addEventListener('scroll', onScroll, { passive: true });
      return () => {
        reset(true);
        scrollEl.removeEventListener('touchstart', onStart);
        scrollEl.removeEventListener('touchmove', onMove);
        scrollEl.removeEventListener('touchend', onEnd);
        scrollEl.removeEventListener('touchcancel', onEnd);
        scrollEl.removeEventListener('scroll', onScroll);
      };
    }

    function playCardExpansion(triggerEl, onPrepare, onSettled) {
      const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduced || !triggerEl) {
        onPrepare();
        onSettled?.();
        return () => {};
      }
      const rect = triggerEl.getBoundingClientRect();
      const ghost = document.createElement('div');
      ghost.className = 'se-mode-expansion';
      ghost.style.left = `${rect.left}px`;
      ghost.style.top = `${rect.top}px`;
      ghost.style.width = `${rect.width}px`;
      ghost.style.height = `${rect.height}px`;
      document.body.appendChild(ghost);

      document.body.classList.add('se-sheet-preparing');
      onPrepare();
      ghost.getBoundingClientRect();

      let raf2 = 0;
      let t1 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          ghost.classList.add('is-expanded');
          document.body.classList.add('se-sheet-opening');
          t1 = setTimeout(() => {
            document.body.classList.remove('se-sheet-preparing', 'se-sheet-opening');
            ghost.remove();
            onSettled?.();
          }, 530);
        });
      });

      return () => {
        cancelAnimationFrame(raf1);
        cancelAnimationFrame(raf2);
        clearTimeout(t1);
        document.body.classList.remove('se-sheet-preparing', 'se-sheet-opening');
        ghost.remove();
      };
    }

    function titleOf(summary, projection) {
      const vals = projection?.values ?? summary?.projections?.values ?? {};
      const raw = vals.title ?? vals.sessionTitle ?? vals.sessionListMetadata?.title ?? summary?.title;
      if (typeof raw === 'string' && raw.trim()) return raw.trim();
      if (raw && typeof raw === 'object') {
        const text = raw.text ?? raw.value;
        if (typeof text === 'string' && text.trim()) return text.trim();
      }
      return 'Untitled session';
    }

    function shortDir(cwd) {
      if (!cwd) return 'workspace';
      if (cwd === COMPANION_CWD) return 'companion';
      const parts = cwd.replace(/\/+$/, '').split('/');
      return parts[parts.length - 1] || cwd;
    }

    function relativeTime(ms) {
      if (!ms) return '';
      const diff = Math.max(0, Date.now() - ms);
      const min = Math.floor(diff / 60000);
      if (min < 1) return 'now';
      if (min < 60) return `${min}m`;
      const hrs = Math.floor(min / 60);
      if (hrs < 24) return `${hrs}h`;
      const days = Math.floor(hrs / 24);
      if (days === 1) return 'yesterday';
      if (days < 30) return `${days}d`;
      return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    }

    async function fetchColdSafeEvents(sessionId, maxMessages = 30, signal) {
      const res = await fetch('/api/session/events', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
          type: 'client-request',
          rpcId: `peek-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          method: 'session/events',
          payload: {
            args: {
              request: {
                address: { kind: 'session', sessionId },
                maxMessages,
              },
            },
          },
        }),
      });
      const json = await res.json();
      if (!json?.result?.ok) {
        throw new Error(json?.result?.error?.message || 'Failed to load history');
      }
      return json.result.value?.records ?? [];
    }

    function parsePeekMessages(records) {
      const out = [];
      for (let i = 0; i < records.length; i++) {
        const ev = records[i]?.event ?? records[i];
        if (!ev || (ev.type !== 'user/message' && ev.type !== 'assistant/message')) continue;
        const msg = ev.data?.message;
        if (!msg || !Array.isArray(msg.content)) continue;
        const texts = [];
        const tools = [];
        for (const part of msg.content) {
          if (part?.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
            texts.push(part.text.trim());
          } else if (part?.type === 'tool-call' && part.name) {
            tools.push(part.name);
          } else if (part?.type === 'image') {
            texts.push('[image]');
          }
        }
        if (!texts.length && !tools.length) continue;
        out.push({
          key: msg.id || `${ev.type}-${i}`,
          role: ev.type === 'user/message' ? 'user' : 'assistant',
          text: texts.join('\n\n'),
          tools,
        });
      }
      return out;
    }

    function PeekSheet({ session, onClose }) {
      const [messages, setMessages] = useState([]);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState(null);
      const sheetRef = useRef(null);
      const scrollRef = useRef(null);
      const closeTimerRef = useRef(null);

      const load = useCallback((signal) => {
        setLoading(true);
        setError(null);
        fetchColdSafeEvents(session.id, 30, signal)
          .then((recs) => {
            if (signal?.aborted) return;
            setMessages(parsePeekMessages(recs));
            setLoading(false);
          })
          .catch((err) => {
            if (signal?.aborted) return;
            setError(err?.message || 'Failed to read session');
            setLoading(false);
          });
      }, [session.id]);

      useEffect(() => {
        const ac = new AbortController();
        load(ac.signal);
        let interval = null;
        if (session.running) {
          interval = setInterval(() => load(ac.signal), 4000);
        }
        return () => {
          ac.abort();
          if (interval) clearInterval(interval);
        };
      }, [load, session.running]);

      useEffect(() => {
        const el = scrollRef.current;
        if (!el || loading) return;
        el.scrollTop = el.scrollHeight;
      }, [messages.length, loading]);

      useEffect(() => {
        const el = scrollRef.current;
        if (!el) return;
        return attachRubberBand(el, '.se-peek-msg');
      }, []);

      const closeAnimated = useCallback(({ fromSwipe = false, startPx = 0 } = {}) => {
        const el = sheetRef.current;
        if (!el) { onClose(); return; }
        if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
        el.classList.remove('is-swiping');
        if (fromSwipe) {
          el.style.setProperty('--se-peek-swipe-x', `${startPx}px`);
          el.classList.add('is-closing', 'is-swipe-closing');
          requestAnimationFrame(() => {
            el.style.setProperty('--se-peek-swipe-x', `${window.innerWidth}px`);
          });
        } else {
          el.style.removeProperty('--se-peek-swipe-x');
          el.classList.remove('is-swipe-closing');
          el.classList.add('is-closing');
        }
        closeTimerRef.current = setTimeout(() => {
          closeTimerRef.current = null;
          onClose();
        }, 360);
      }, [onClose]);

      useEffect(() => () => {
        if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
      }, []);

      useEffect(() => {
        const el = sheetRef.current;
        if (!el) return;
        let startX = 0;
        let startY = 0;
        let startAt = 0;
        let tracking = false;
        let axis = 'idle';

        const onStart = (e) => {
          if (e.touches.length !== 1) return;
          const t = e.touches[0];
          tracking = true;
          axis = 'pending';
          startX = t.clientX;
          startY = t.clientY;
          startAt = performance.now();
        };
        const onMove = (e) => {
          if (!tracking || e.touches.length !== 1) return;
          const t = e.touches[0];
          const rawDx = t.clientX - startX;
          const dx = Math.max(0, rawDx);
          const dy = t.clientY - startY;
          if (axis === 'pending' && Math.max(Math.abs(rawDx), Math.abs(dy)) > 9) {
            if (rawDx > 0 && rawDx > Math.abs(dy) * 1.15) {
              axis = 'horizontal';
              el.classList.add('is-swiping');
            } else if (Math.abs(dy) >= Math.abs(rawDx) || rawDx < 0) {
              axis = 'vertical';
              tracking = false;
            }
          }
          if (axis !== 'horizontal') return;
          if (e.cancelable) e.preventDefault();
          el.style.setProperty('--se-peek-swipe-x', `${Math.min(dx, window.innerWidth)}px`);
        };
        const onEnd = (e) => {
          if (!tracking) return;
          const t = e.changedTouches && e.changedTouches[0];
          const dx = Math.max(0, (t ? t.clientX : startX) - startX);
          const vel = dx / Math.max(1, performance.now() - startAt);
          const shouldClose = e.type === 'touchend' && axis === 'horizontal' && (dx >= SWIPE_CLOSE_PX || vel > SWIPE_VELOCITY);
          tracking = false;
          const wasH = axis === 'horizontal';
          axis = 'idle';
          if (!wasH) return;
          if (shouldClose) {
            closeAnimated({ fromSwipe: true, startPx: Math.min(dx, window.innerWidth) });
          } else {
            el.classList.remove('is-swiping');
            el.style.removeProperty('--se-peek-swipe-x');
          }
        };
        el.addEventListener('touchstart', onStart, { passive: true });
        el.addEventListener('touchmove', onMove, { passive: false });
        el.addEventListener('touchend', onEnd, { passive: true });
        el.addEventListener('touchcancel', onEnd, { passive: true });
        return () => {
          el.removeEventListener('touchstart', onStart);
          el.removeEventListener('touchmove', onMove);
          el.removeEventListener('touchend', onEnd);
          el.removeEventListener('touchcancel', onEnd);
        };
      }, [closeAnimated]);

      return ReactDOM.createPortal(
        h('div', { className: 'se-peek-sheet', ref: sheetRef, role: 'dialog', 'aria-modal': 'true' },
          h('header', { className: 'se-peek-header' },
            h('button', {
              type: 'button',
              className: 'se-pill-btn se-ripple-surface',
              onClick: () => closeAnimated({ fromSwipe: false }),
            }, '‹ Back'),
            h('div', { className: 'se-peek-head-meta' },
              h('div', { className: 'se-peek-title' }, session.title),
              h('div', { className: 'se-peek-sub' },
                h('span', { className: 'se-dir-badge' }, session.dirLabel),
                session.running ? h('span', { className: 'se-live-pill' }, h('span', { className: 'se-live-dot' }), 'LIVE') : null
              )
            ),
            h('button', {
              type: 'button',
              className: 'se-pill-btn se-ripple-surface',
              onClick: () => load(),
              disabled: loading,
              'aria-label': 'Refresh',
            }, loading ? '…' : '↻')
          ),
          h('div', { className: 'se-peek-scroll', ref: scrollRef },
            h('div', { className: 'se-peek-body' },
              error
                ? h('div', { className: 'se-empty' }, error)
                : loading && messages.length === 0
                  ? h('div', { className: 'se-empty' }, 'Loading history (read-only)…')
                  : messages.length === 0
                    ? h('div', { className: 'se-empty' }, 'No visible messages in this session.')
                    : messages.map((m) =>
                        h('div', { key: m.key, className: `se-peek-msg is-${m.role}` },
                          h('div', { className: 'se-peek-role' }, m.role === 'user' ? 'You' : 'Assistant'),
                          m.text ? h('div', { className: 'se-peek-text' }, m.text) : null,
                          m.tools.length > 0
                            ? h('div', { className: 'se-peek-tools' },
                                m.tools.map((name, idx) => h('span', { key: `${name}-${idx}`, className: 'se-tool-chip' }, `⚙ ${name}`))
                              )
                            : null
                        )
                      )
            )
          ),
          h('footer', { className: 'se-peek-footer' },
            h('span', { className: 'se-peek-lock-note' }, 'Peek mode • read-only (does not lock dsh-tui)')
          )
        ),
        document.body
      );
    }

    function CompanionOverlay({ useSessions, sessions, workspaces, uiWorkspace, layout }) {
      const listState = useSessions((s) => s);
      const [view, setView] = useState('home');
      const [peekSession, setPeekSession] = useState(null);
      const [query, setQuery] = useState('');
      const [filter, setFilter] = useState('companion');
      const [searchHits, setSearchHits] = useState(null);
      const [searching, setSearching] = useState(false);
      const [creating, setCreating] = useState(false);
      const scrollRef = useRef(null);
      const homeRef = useRef(null);
      const closeTimerRef = useRef(null);

      const closeChatWithSlide = useCallback(({ fromSwipe = false, startPx = 0 } = {}) => {
        if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
        const body = document.body;
        body.classList.remove('se-chat-swiping');
        if (fromSwipe) {
          body.style.setProperty('--se-chat-swipe-x', `${startPx}px`);
          body.classList.add('se-chat-closing', 'is-swipe-closing');
          requestAnimationFrame(() => {
            body.style.setProperty('--se-chat-swipe-x', `${window.innerWidth}px`);
          });
        } else {
          body.style.removeProperty('--se-chat-swipe-x');
          body.classList.remove('is-swipe-closing');
          body.classList.add('se-chat-closing');
        }
        closeTimerRef.current = setTimeout(() => {
          closeTimerRef.current = null;
          if (typeof ReactDOM.flushSync === 'function') {
            ReactDOM.flushSync(() => setView('home'));
          } else {
            setView('home');
          }
          requestAnimationFrame(() => {
            body.classList.remove('se-chat-closing', 'is-swipe-closing', 'se-chat-swiping');
            body.style.removeProperty('--se-chat-swipe-x');
          });
        }, 380);
      }, []);

      useEffect(() => () => {
        if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
        document.body.classList.remove('se-chat-closing', 'is-swipe-closing', 'se-chat-swiping');
        document.body.style.removeProperty('--se-chat-swipe-x');
      }, []);

      useEffect(() => attachRipple(document.body), []);

      useEffect(() => {
        if (view !== 'home') return;
        const el = scrollRef.current;
        if (!el) return;
        return attachRubberBand(el);
      }, [view]);

      useEffect(() => {
        document.body.classList.toggle('se-companion-home-open', view === 'home');
        return () => document.body.classList.remove('se-companion-home-open');
      }, [view]);

      useEffect(() => {
        window.__dshCompanionBack = () => {
          if (peekSession) {
            setPeekSession(null);
            return true;
          }
          if (view === 'chat') {
            closeChatWithSlide({ fromSwipe: false });
            return true;
          }
          return false;
        };
        return () => { delete window.__dshCompanionBack; };
      }, [peekSession, view, closeChatWithSlide]);

      useEffect(() => {
        if (view !== 'chat') return;
        let startX = 0;
        let startY = 0;
        let startAt = 0;
        let tracking = false;
        let axis = 'idle';

        const isBlockedTarget = (target) => {
          if (!target || !target.closest) return false;
          if (target.closest('input, textarea, select, [contenteditable]')) return true;
          const scrollable = target.closest('pre, code, table');
          if (scrollable && scrollable.scrollWidth > scrollable.clientWidth + 4) return true;
          return false;
        };

        const onStart = (e) => {
          if (e.touches.length !== 1) return;
          if (isBlockedTarget(e.target)) return;
          const touch = e.touches[0];
          tracking = true;
          axis = 'pending';
          startX = touch.clientX;
          startY = touch.clientY;
          startAt = performance.now();
        };

        const onMove = (e) => {
          if (!tracking || e.touches.length !== 1) return;
          const touch = e.touches[0];
          const rawDx = touch.clientX - startX;
          const dx = Math.max(0, rawDx);
          const dy = touch.clientY - startY;

          if (axis === 'pending' && Math.max(Math.abs(rawDx), Math.abs(dy)) > 9) {
            if (rawDx > 0 && rawDx > Math.abs(dy) * 1.15) {
              axis = 'horizontal';
              document.body.classList.remove('se-chat-closing', 'is-swipe-closing');
              document.body.classList.add('se-chat-swiping');
            } else if (Math.abs(dy) >= Math.abs(rawDx) || rawDx < 0) {
              axis = 'vertical';
              tracking = false;
            }
          }
          if (axis !== 'horizontal') return;
          if (e.cancelable) e.preventDefault();
          document.body.style.setProperty('--se-chat-swipe-x', `${Math.min(dx, window.innerWidth)}px`);
        };

        const onEnd = (e) => {
          if (!tracking) return;
          const touch = e.changedTouches && e.changedTouches[0];
          const dx = Math.max(0, (touch ? touch.clientX : startX) - startX);
          const velocity = dx / Math.max(1, performance.now() - startAt);
          const shouldClose = e.type === 'touchend'
            && axis === 'horizontal'
            && (dx >= SWIPE_CLOSE_PX || velocity > SWIPE_VELOCITY);

          tracking = false;
          const wasHorizontal = axis === 'horizontal';
          axis = 'idle';

          if (!wasHorizontal) return;
          if (shouldClose) {
            closeChatWithSlide({ fromSwipe: true, startPx: Math.min(dx, window.innerWidth) });
          } else {
            document.body.classList.remove('se-chat-swiping');
            document.body.style.removeProperty('--se-chat-swipe-x');
          }
        };

        window.addEventListener('touchstart', onStart, { passive: true });
        window.addEventListener('touchmove', onMove, { passive: false });
        window.addEventListener('touchend', onEnd, { passive: true });
        window.addEventListener('touchcancel', onEnd, { passive: true });
        return () => {
          window.removeEventListener('touchstart', onStart);
          window.removeEventListener('touchmove', onMove);
          window.removeEventListener('touchend', onEnd);
          window.removeEventListener('touchcancel', onEnd);
        };
      }, [view, closeChatWithSlide]);

      useEffect(() => {
        const trimmed = query.trim();
        if (!trimmed) {
          setSearchHits(null);
          setSearching(false);
          return;
        }
        const ac = new AbortController();
        setSearching(true);
        const timer = setTimeout(() => {
          sessions.search(trimmed, ac.signal).then((res) => {
            if (ac.signal.aborted) return;
            const map = new Map();
            if (res && res.ok && res.value && Array.isArray(res.value.items)) {
              for (const item of res.value.items) map.set(item.sessionId, item.snippet);
            }
            setSearchHits(map);
            setSearching(false);
          }).catch(() => {
            if (!ac.signal.aborted) {
              setSearchHits(new Map());
              setSearching(false);
            }
          });
        }, 220);
        return () => {
          clearTimeout(timer);
          ac.abort();
        };
      }, [query, sessions]);

      const rows = useMemo(() => {
        const ids = listState?.ids ?? [];
        const byId = listState?.byId ?? {};
        const projs = listState?.projectionsBySession ?? {};
        const out = [];
        for (const id of ids) {
          const item = byId[id];
          if (!item || item.origin === 'subagent' || item.origin === 'side' || item.blank) continue;
          out.push({
            id,
            cwd: item.cwd || '',
            dirLabel: shortDir(item.cwd),
            title: titleOf(item, projs[id]),
            updatedAt: item.updatedAt || 0,
            running: Boolean(item.running),
            isCompanion: item.cwd === COMPANION_CWD,
          });
        }
        out.sort((a, b) => {
          if (a.running !== b.running) return a.running ? -1 : 1;
          return b.updatedAt - a.updatedAt;
        });
        return out;
      }, [listState]);

      const companionRows = useMemo(() => rows.filter((r) => r.isCompanion), [rows]);
      const projectRows = useMemo(() => rows.filter((r) => !r.isCompanion), [rows]);
      const runningCount = useMemo(() => rows.filter((r) => r.running).length, [rows]);

      const filtered = useMemo(() => {
        const needle = query.trim().toLowerCase();
        return rows.filter((r) => {
          if (filter === 'companion' && !r.isCompanion) return false;
          if (filter === 'projects' && r.isCompanion) return false;
          if (filter === 'running' && !r.running) return false;
          if (!needle) return true;
          if (searchHits && searchHits.has(r.id)) return true;
          return `${r.title} ${r.cwd} ${r.dirLabel}`.toLowerCase().includes(needle);
        });
      }, [rows, filter, query, searchHits]);

      const heroSession = useMemo(() => {
        const runningCompanion = companionRows.find((r) => r.running);
        if (runningCompanion) return runningCompanion;
        return companionRows[0] || null;
      }, [companionRows]);

      const openSessionCard = useCallback((item, triggerEl) => {
        if (!item.isCompanion) {
          playCardExpansion(triggerEl, () => {
            setPeekSession(item);
          });
          return;
        }
        playCardExpansion(triggerEl, () => {
          layout?.selectPanel?.(null);
          uiWorkspace.openSession(item.id);
          setView('chat');
        });
      }, [layout, uiWorkspace]);

      const startNewChat = useCallback((triggerEl) => {
        if (creating) return;
        setCreating(true);
        const wsTask = workspaces.create({ path: COMPANION_CWD })
          .then((ws) => {
            const wsId = ws?.workspaceId ?? ws?.id;
            if (wsId) return uiWorkspace.openWorkspace(wsId);
            return sessions.create({ cwd: COMPANION_CWD }).then((id) => uiWorkspace.openSession(id));
          })
          .catch(() => sessions.create({ cwd: COMPANION_CWD }).then((id) => uiWorkspace.openSession(id)).catch(() => {}))
          .finally(() => setCreating(false));

        playCardExpansion(triggerEl, () => {
          layout?.selectPanel?.(null);
          setView('chat');
          void wsTask;
        });
      }, [creating, workspaces, sessions, layout, uiWorkspace]);

      const homePortal = ReactDOM.createPortal(
        h('div', { className: `se-home-backdrop ${view === 'chat' ? 'is-underlay' : ''}`, ref: homeRef },
        h('div', { className: 'se-home-scroll', ref: scrollRef },
          h('div', { className: 'se-home-shell' },
            h('header', { className: 'se-home-header' },
              h('div', { className: 'se-brand-block' },
                h(MaidAvatar, { active: runningCount > 0 }),
                h('div', null,
                  h('div', { className: 'se-eyebrow' }, 'ASSISTANT • DSH 0.3'),
                  h('h1', { className: 'se-title' }, 'Companion')
                )
              ),
              h('div', { className: 'se-header-actions' },
                h('button', {
                  type: 'button',
                  className: 'se-pill-btn se-pill-accent se-ripple-surface',
                  disabled: creating,
                  onClick: (e) => startNewChat(e.currentTarget),
                }, creating ? 'Creating…' : '+ New')
              )
            ),

            h('div', { className: 'se-chrome-rule', 'aria-hidden': 'true' }),

            h('button', {
              type: 'button',
              className: `se-hero se-ripple-surface ${heroSession?.running ? 'is-running' : ''}`,
              onClick: (e) => heroSession ? openSessionCard(heroSession, e.currentTarget) : startNewChat(e.currentTarget),
            },
              h('div', { className: 'se-hero-top' },
                h('span', { className: 'se-eyebrow' },
                  heroSession?.running
                    ? 'COMPANION • LIVE'
                    : heroSession
                      ? 'RESUME COMPANION CHAT'
                      : 'PERSONAL ASSISTANT'
                ),
                h('span', { className: 'se-status-chip' },
                  runningCount > 0 ? `${runningCount} active` : `${companionRows.length} in companion`
                )
              ),
              h('div', { className: 'se-hero-title' },
                heroSession ? heroSession.title : 'Start first conversation'
              ),
              h('div', { className: 'se-hero-meta' },
                heroSession
                  ? h(React.Fragment, null,
                      h('span', { className: 'se-dir-badge' }, heroSession.dirLabel),
                      h('span', { className: 'se-meta-sep' }, '•'),
                      h('span', null, relativeTime(heroSession.updatedAt)),
                      h('span', { className: 'se-hero-cta' }, 'Open →')
                    )
                  : h('span', null, 'Tap to open a chat in the Companion workspace →')
              )
            ),

            h('div', { className: 'se-search-wrap' },
              h('input', {
                type: 'search',
                className: 'se-search-input',
                placeholder: 'Search title, folder, or message…',
                value: query,
                onChange: (e) => setQuery(e.target.value),
              }),
              searching ? h('span', { className: 'se-search-status' }, '…') : null
            ),

            h('div', { className: 'se-filter-row' },
              [
                ['companion', `Companion (${companionRows.length})`],
                ['projects', `Projects · peek (${projectRows.length})`],
                ['running', `Active (${runningCount})`],
              ].map(([key, label]) =>
                h('button', {
                  key,
                  type: 'button',
                  className: `se-filter-chip se-ripple-surface ${filter === key ? 'is-active' : ''}`,
                  onClick: () => setFilter(key),
                }, label)
              )
            ),

            h('section', { className: 'se-session-list', 'aria-label': 'Sessions' },
              filtered.length === 0
                ? h('div', { className: 'se-empty' },
                    query.trim()
                      ? `No sessions match "${query.trim()}".`
                      : filter === 'companion'
                        ? 'No Companion chats yet. Tap "+ New" above.'
                        : 'No sessions in this tab.'
                  )
                : filtered.slice(0, 60).map((item) => {
                    const snippet = searchHits && searchHits.get(item.id);
                    return h('button', {
                      key: item.id,
                      type: 'button',
                      className: `se-session-card se-ripple-surface ${item.running ? 'is-running' : ''} ${!item.isCompanion ? 'is-readonly' : ''}`,
                      onClick: (e) => openSessionCard(item, e.currentTarget),
                    },
                      h('div', { className: 'se-card-head' },
                        h('span', { className: 'se-card-title' }, item.title),
                        item.running
                          ? h('span', { className: 'se-live-pill' }, h('span', { className: 'se-live-dot' }), item.isCompanion ? 'LIVE' : 'LIVE · PEEK')
                          : !item.isCompanion
                            ? h('span', { className: 'se-peek-tag' }, `PEEK · ${relativeTime(item.updatedAt)}`)
                            : h('span', { className: 'se-card-time' }, relativeTime(item.updatedAt))
                      ),
                      h('div', { className: 'se-card-sub' },
                        h('span', { className: `se-dir-badge ${item.isCompanion ? 'is-companion' : ''}` }, item.dirLabel),
                        item.cwd && item.cwd !== COMPANION_CWD
                          ? h('span', { className: 'se-card-path' }, item.cwd.replace(/^\/home\/[^/]+/, '~'))
                          : null
                      ),
                      snippet ? h('div', { className: 'se-card-snippet' }, snippet) : null
                    );
                  })
            )
          )
        )
      ),
        document.body
      );

      const chatChrome = view === 'chat'
        ? h('div', { className: 'se-chat-chrome' },
            h('button', {
              type: 'button',
              className: 'se-back-pill se-ripple-surface',
              onClick: () => closeChatWithSlide({ fromSwipe: false }),
              'aria-label': 'Back to sessions',
            },
              h('span', { className: 'se-back-chevron' }, '‹'),
              h('span', { className: 'se-back-label' }, 'Sessions'),
              runningCount > 0 ? h('span', { className: 'se-live-dot' }) : null
            )
          )
        : null;

      return h(React.Fragment, null,
        homePortal,
        chatChrome,
        peekSession ? h(PeekSheet, { session: peekSession, onClose: () => setPeekSession(null) }) : null
      );
    }

    const inject = ['slots', 'theme', 'sessions', 'workspaces', 'uiWorkspace', 'layout'];

    function apply(ctx) {
      ctx.effect(() => {
        const disposeTokens = ctx.theme.overrideTokens('alex-companion-ui', DSH_TOKEN_OVERRIDES);
        let disposeTheme = () => {};
        let themeId = 'dark';
        try {
          disposeTheme = ctx.theme.register({
            id: 'symbian-se',
            colorScheme: 'dark',
            tokens: Object.fromEntries(Object.entries(DSH_TOKEN_OVERRIDES).map(([k, v]) => [k, v.dark])),
          });
          themeId = 'symbian-se';
        } catch {}

        const ensureDark = () => {
          try {
            const snap = ctx.theme.getTheme();
            if (snap.active?.colorScheme !== 'dark' || (themeId === 'symbian-se' && snap.active?.id !== 'symbian-se')) {
              ctx.theme.setTheme(themeId);
            }
          } catch {}
        };
        ensureDark();
        const offChange = ctx.on('theme/change', ensureDark);

        return () => {
          offChange();
          disposeTokens();
          disposeTheme();
        };
      }, 'alex-companion-ui: theme');

      const BoundOverlay = (slotProps) => h(CompanionOverlay, {
        useSessions: slotProps.useSessions,
        sessions: ctx.sessions,
        workspaces: ctx.workspaces,
        uiWorkspace: ctx.uiWorkspace,
        layout: ctx.layout,
      });

      ctx.slots.inject('shell.overlay', () =>
        ctx.slots.register(
          {
            name: 'shell.overlay',
            id: 'alex-companion-home',
          },
          BoundOverlay
        )
      );
    }

    exports.inject = inject;
    exports.apply = apply;
    return module.exports;
  },
  meta: () => ({
    stylesheets: {
      'companion-ui.css': {
        text: () => `
:root {
  --se-bg-deep: #080B0F;
  --se-bg-surface: #10161D;
  --se-bg-surface-high: #18212C;
  --se-accent: #FF6A1A;
  --se-accent-soft: #FF9B5E;
  --se-accent-rgb: 255, 106, 26;
  --se-cyan: #38C6F4;
  --se-cyan-rgb: 56, 198, 244;
  --se-green: #3DDC84;
  --se-green-rgb: 61, 220, 132;
  --se-text: #F3F6FA;
  --se-muted: #8293A8;
  --se-outline: rgba(148, 168, 192, 0.18);
  --se-font: "Inter", "SF Pro Display", system-ui, -apple-system, sans-serif;
}

html, body {
  overflow: hidden;
  overscroll-behavior: none;
}

body {
  background: var(--se-bg-deep) !important;
  color: var(--se-text);
  font-family: var(--se-font);
  -webkit-tap-highlight-color: transparent;
}

.se-ripple-surface {
  position: relative;
  overflow: hidden;
}

.se-ripple-span {
  position: absolute;
  border-radius: 50%;
  background: rgba(var(--se-accent-rgb), 0.28);
  transform: scale(0);
  animation: se-ripple-grow 540ms cubic-bezier(.2, .8, .2, 1) forwards;
  pointer-events: none;
}

@keyframes se-ripple-grow {
  to { transform: scale(2.4); opacity: 0; }
}

.se-mode-expansion {
  position: fixed;
  z-index: 940;
  border-radius: 22px;
  background:
    radial-gradient(circle at 110% -8%, rgba(var(--se-accent-rgb), 0.24), transparent 38%),
    linear-gradient(180deg, #161F2A, #0D131C 54%, #080B0F);
  border: 1px solid rgba(var(--se-accent-rgb), 0.34);
  box-shadow: 0 28px 90px rgba(0, 0, 0, 0.56);
  pointer-events: none;
  transition:
    left 500ms cubic-bezier(.4, 0, .2, 1),
    top 500ms cubic-bezier(.4, 0, .2, 1),
    width 500ms cubic-bezier(.4, 0, .2, 1),
    height 500ms cubic-bezier(.4, 0, .2, 1),
    border-radius 500ms cubic-bezier(.4, 0, .2, 1);
}

.se-mode-expansion.is-expanded {
  left: 0 !important;
  top: 0 !important;
  width: 100vw !important;
  height: 100dvh !important;
  border-radius: 0;
}

.se-home-backdrop {
  position: fixed;
  inset: 0;
  z-index: 900;
  pointer-events: auto;
  background:
    radial-gradient(circle at 92% 6%, rgba(var(--se-accent-rgb), 0.16), transparent 38%),
    radial-gradient(circle at 8% 92%, rgba(var(--se-cyan-rgb), 0.12), transparent 42%),
    var(--se-bg-deep);
}

.se-home-scroll {
  height: 100%;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
}

.se-home-scroll::-webkit-scrollbar,
.se-peek-scroll::-webkit-scrollbar {
  display: none;
}

.se-home-shell {
  min-height: 100dvh;
  max-width: 520px;
  margin: 0 auto;
  padding: calc(max(var(--se-safe-top, 0px), env(safe-area-inset-top, 0px)) + 14px) 14px calc(max(var(--se-safe-bottom, 0px), env(safe-area-inset-bottom, 0px)) + 44px);
  display: grid;
  align-content: start;
  gap: 13px;
}

.se-home-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 4px 2px;
}

.se-brand-block {
  display: flex;
  align-items: center;
  gap: 11px;
}

.se-orb {
  width: 52px;
  height: 50px;
  padding: 0;
  margin: -4px 0 -4px -2px;
  border: none;
  background: transparent;
  cursor: pointer;
  flex-shrink: 0;
  display: grid;
  place-items: center;
}

.se-orb:active .se-maid-avatar {
  transform: scaleX(-1) scale(0.92);
}

.se-maid-avatar {
  width: 100%;
  height: 100%;
  object-fit: contain;
  transform: scaleX(-1);
  transition: transform 140ms cubic-bezier(0.34, 1.56, 0.64, 1);
  image-rendering: pixelated;
  display: block;
}

.se-eyebrow {
  color: var(--se-accent-soft);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.16em;
  text-transform: uppercase;
}

.se-title {
  margin: 2px 0 0;
  font-size: 24px;
  font-weight: 760;
  letter-spacing: -0.04em;
  line-height: 1.05;
  color: var(--se-text);
}

.se-chrome-rule {
  height: 1px;
  background: linear-gradient(90deg, rgba(var(--se-accent-rgb), 0.55), rgba(var(--se-cyan-rgb), 0.4), transparent);
  opacity: 0.85;
}

.se-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.se-pill-btn {
  border: 1px solid var(--se-outline);
  background: var(--se-bg-surface);
  color: var(--se-text);
  border-radius: 999px;
  padding: 8px 14px;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}

.se-pill-accent {
  background: var(--se-accent);
  border-color: rgba(255, 255, 255, 0.14);
  color: #1A0A02;
  box-shadow: 0 6px 20px rgba(var(--se-accent-rgb), 0.28);
}

.se-hero {
  width: 100%;
  padding: 18px;
  border-radius: 24px;
  border: 1px solid rgba(var(--se-accent-rgb), 0.34);
  background:
    radial-gradient(circle at 105% -12%, rgba(var(--se-accent-rgb), 0.30), transparent 48%),
    radial-gradient(circle at -8% 110%, rgba(var(--se-cyan-rgb), 0.14), transparent 45%),
    linear-gradient(145deg, rgba(24, 33, 44, 0.98), rgba(12, 17, 24, 0.99));
  box-shadow: 0 16px 44px rgba(0, 0, 0, 0.40);
  color: var(--se-text);
  text-align: left;
  cursor: pointer;
  display: grid;
  gap: 10px;
}

.se-hero.is-running {
  border-color: rgba(var(--se-green-rgb), 0.45);
  background:
    radial-gradient(circle at 105% -12%, rgba(var(--se-green-rgb), 0.26), transparent 48%),
    linear-gradient(145deg, rgba(22, 34, 42, 0.98), rgba(11, 17, 22, 0.99));
}

.se-hero-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}

.se-status-chip {
  font-size: 11px;
  font-weight: 650;
  color: var(--se-muted);
  background: rgba(8, 11, 15, 0.55);
  border: 1px solid var(--se-outline);
  border-radius: 999px;
  padding: 3px 9px;
}

.se-hero-title {
  font-size: 18px;
  font-weight: 720;
  letter-spacing: -0.02em;
  line-height: 1.25;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.se-hero-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--se-muted);
}

.se-hero-cta {
  margin-left: auto;
  color: var(--se-accent-soft);
  font-weight: 700;
}

.se-search-wrap {
  position: relative;
}

.se-search-input {
  width: 100%;
  padding: 12px 14px;
  border-radius: 16px;
  border: 1px solid var(--se-outline);
  background: var(--se-bg-surface);
  color: var(--se-text);
  font-size: 13.5px;
  outline: none;
  transition: border-color 180ms ease, box-shadow 180ms ease;
}

.se-search-input:focus {
  border-color: rgba(var(--se-accent-rgb), 0.6);
  box-shadow: 0 0 0 3px rgba(var(--se-accent-rgb), 0.14);
}

.se-search-status {
  position: absolute;
  right: 14px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--se-accent-soft);
  font-weight: 700;
}

.se-filter-row {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  padding-bottom: 2px;
}

.se-filter-chip {
  flex-shrink: 0;
  padding: 7px 12px;
  border-radius: 999px;
  border: 1px solid var(--se-outline);
  background: rgba(16, 22, 29, 0.8);
  color: var(--se-muted);
  font-size: 12px;
  font-weight: 650;
  cursor: pointer;
  transition: border-color 180ms ease, background 180ms ease, color 180ms ease;
}

.se-filter-chip.is-active {
  border-color: var(--se-accent);
  background: rgba(var(--se-accent-rgb), 0.16);
  color: var(--se-text);
}

.se-session-list {
  display: grid;
  gap: 10px;
}

.se-session-card {
  width: 100%;
  padding: 14px 15px;
  border-radius: 18px;
  border: 1px solid var(--se-outline);
  background: linear-gradient(155deg, rgba(20, 28, 38, 0.94), rgba(14, 20, 27, 0.98));
  color: var(--se-text);
  text-align: left;
  cursor: pointer;
  display: grid;
  gap: 7px;
  transition: border-color 180ms ease, transform 160ms ease;
}

.se-session-card:active {
  transform: scale(0.985);
}

.se-session-card.is-running {
  border-color: rgba(var(--se-green-rgb), 0.38);
}

.se-card-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px;
}

.se-card-title {
  font-size: 14px;
  font-weight: 660;
  line-height: 1.3;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.se-card-time {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--se-muted);
  font-variant-numeric: tabular-nums;
}

.se-card-sub {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.se-dir-badge {
  flex-shrink: 0;
  font-size: 10.5px;
  font-weight: 700;
  color: var(--se-cyan);
  background: rgba(var(--se-cyan-rgb), 0.12);
  border: 1px solid rgba(var(--se-cyan-rgb), 0.26);
  border-radius: 999px;
  padding: 2px 8px;
}

.se-dir-badge.is-companion {
  color: var(--se-accent-soft);
  background: rgba(var(--se-accent-rgb), 0.14);
  border-color: rgba(var(--se-accent-rgb), 0.30);
}

.se-card-path {
  font-size: 11px;
  color: var(--se-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.se-card-snippet {
  font-size: 11.5px;
  color: #B3C0D1;
  background: rgba(8, 11, 15, 0.55);
  border-left: 2px solid var(--se-accent);
  border-radius: 6px;
  padding: 6px 8px;
  line-height: 1.35;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.se-live-pill {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.08em;
  color: var(--se-green);
  background: rgba(var(--se-green-rgb), 0.14);
  border: 1px solid rgba(var(--se-green-rgb), 0.32);
  border-radius: 999px;
  padding: 2px 8px;
}

.se-live-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--se-green);
  box-shadow: 0 0 8px var(--se-green);
  animation: se-pulse 1.6s ease-in-out infinite;
}

@keyframes se-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.82); }
}

.se-empty {
  text-align: center;
  color: var(--se-muted);
  font-size: 13px;
  padding: 36px 16px;
  border-radius: 18px;
  border: 1px dashed var(--se-outline);
}

.se-chat-chrome {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 850;
}

.se-back-pill {
  position: fixed;
  top: calc(max(var(--se-safe-top, 0px), env(safe-area-inset-top, 0px)) + 10px);
  left: 12px;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 13px 7px 10px;
  border-radius: 999px;
  border: 1px solid rgba(var(--se-accent-rgb), 0.34);
  background: rgba(16, 22, 29, 0.88);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  color: var(--se-text);
  font-size: 12.5px;
  font-weight: 700;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.36);
  cursor: pointer;
}

.se-back-chevron {
  color: var(--se-accent-soft);
  font-size: 17px;
  line-height: 1;
  margin-top: -1px;
}

.se-swipe-hint {
  position: fixed;
  left: 0;
  top: 50%;
  width: 38px;
  height: 38px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: rgba(var(--se-accent-rgb), 0.92);
  color: #1A0A02;
  font-size: 22px;
  font-weight: 800;
  box-shadow: 0 8px 24px rgba(var(--se-accent-rgb), 0.45);
  pointer-events: none;
}

.se-home-backdrop.is-underlay {
  z-index: 1;
  pointer-events: none;
  user-select: none;
  animation: none;
  visibility: hidden;
}

.se-home-backdrop.is-underlay .se-home-scroll {
  overflow: hidden;
  pointer-events: none;
}

body.se-chat-swiping .se-home-backdrop.is-underlay,
body.se-chat-closing .se-home-backdrop.is-underlay,
body.se-sheet-preparing .se-home-backdrop.is-underlay {
  visibility: visible;
}

body:not(.se-companion-home-open) #root {
  position: fixed;
  inset: 0;
  z-index: 2;
  box-sizing: border-box;
  overflow: hidden;
  padding-top: max(var(--se-safe-top, 0px), env(safe-area-inset-top, 0px));
  padding-bottom: max(var(--se-safe-bottom, 0px), env(safe-area-inset-bottom, 0px));
  background: var(--se-bg-deep);
  touch-action: pan-y;
  transform: translate3d(var(--se-chat-swipe-x, 0px), 0, 0);
  transition: opacity 340ms ease, transform 380ms cubic-bezier(.2, .8, .2, 1);
  will-change: transform;
}

body.se-sheet-preparing:not(.se-companion-home-open) #root,
body.se-sheet-preparing .se-peek-sheet {
  z-index: 950;
  opacity: 0;
  transition: none !important;
}

body.se-sheet-opening:not(.se-companion-home-open) #root,
body.se-sheet-opening .se-peek-sheet {
  z-index: 950;
  opacity: 1;
  transition: opacity 150ms 340ms ease !important;
}

body.se-chat-swiping #root {
  transition: none !important;
  box-shadow: -18px 0 50px rgba(0, 0, 0, 0.58);
}

body.se-chat-swiping #root::after {
  content: '';
  position: fixed;
  inset: 0 auto 0 0;
  width: 3px;
  background: var(--se-accent);
  box-shadow: 0 0 22px rgba(var(--se-accent-rgb), 0.75);
  pointer-events: none;
  z-index: 999;
}

body.se-chat-closing #root {
  opacity: 0;
  transform: translate3d(18%, 0, 0);
}

body.se-chat-closing.is-swipe-closing #root {
  opacity: 1;
  transform: translate3d(100%, 0, 0);
}

body:not(.se-companion-home-open) #root header {
  padding-left: 112px !important;
}

[data-composer-card] {
  border-color: rgba(148, 168, 192, 0.22) !important;
  margin-bottom: max(var(--se-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 14px) !important;
  transition: border-color 180ms ease, box-shadow 180ms ease;
}

[data-composer-card]:focus-within {
  border-color: rgba(var(--se-accent-rgb), 0.55) !important;
  box-shadow: 0 0 0 2px rgba(var(--se-accent-rgb), 0.14) !important;
}

.se-peek-tag {
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: var(--se-muted);
  background: rgba(8, 11, 15, 0.55);
  border: 1px solid var(--se-outline);
  border-radius: 999px;
  padding: 2px 8px;
}

.se-peek-sheet {
  --se-peek-swipe-x: 0px;
  position: fixed;
  inset: 0;
  z-index: 950;
  display: grid;
  grid-template-rows: auto 1fr auto;
  overflow: hidden;
  background:
    radial-gradient(circle at 110% -8%, rgba(var(--se-cyan-rgb), 0.18), transparent 40%),
    linear-gradient(180deg, #121A24, #0C1219 54%, #080B0F);
  color: var(--se-text);
  touch-action: pan-y;
  transform: translate3d(var(--se-peek-swipe-x), 0, 0);
  transition: opacity 340ms ease, transform 380ms cubic-bezier(.2, .8, .2, 1);
  will-change: transform;
}

.se-peek-sheet.is-swiping {
  transition: none !important;
  box-shadow: -18px 0 50px rgba(0, 0, 0, 0.58);
}

.se-peek-sheet.is-swiping::after {
  content: '';
  position: fixed;
  inset: 0 auto 0 0;
  width: 3px;
  background: var(--se-cyan);
  box-shadow: 0 0 22px rgba(var(--se-cyan-rgb), 0.75);
  pointer-events: none;
}

.se-peek-sheet.is-closing {
  opacity: 0;
  transform: translate3d(18%, 0, 0);
}

.se-peek-sheet.is-closing.is-swipe-closing {
  opacity: 1;
  transform: translate3d(100%, 0, 0);
}

.se-peek-header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: calc(max(var(--se-safe-top, 0px), env(safe-area-inset-top, 0px)) + 10px) 12px 10px;
  border-bottom: 1px solid var(--se-outline);
  background: rgba(16, 22, 29, 0.9);
  backdrop-filter: blur(12px);
}

.se-peek-head-meta {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 4px;
}

.se-peek-title {
  font-size: 13.5px;
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.se-peek-sub {
  display: flex;
  align-items: center;
  gap: 6px;
}

.se-peek-scroll {
  overflow-y: auto;
  overscroll-behavior-y: contain;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
}

@supports (animation-timeline: view()) {
  @media (prefers-reduced-motion: no-preference) {
    .se-session-card.se-session-card {
      animation-name: se-card-push-in, se-card-push-out, se-card-fade-in, se-card-fade-out;
      animation-duration: auto, auto, auto, auto;
      animation-timing-function: linear, linear, linear, linear;
      animation-iteration-count: 1, 1, 1, 1;
      animation-fill-mode: both, both, both, forwards;
      animation-composition: add, add, replace, replace;
      animation-timeline: view(block), view(block), view(block), view(block);
      animation-range-start: entry 0%, exit 0%, entry 0%, exit 0%;
      animation-range-end: entry 78%, exit 100%, entry 50%, exit 100%;
    }
    @keyframes se-card-push-in {
      0%   { animation-timing-function: cubic-bezier(.19, .82, .3, 1); transform: translateY(26px); }
      54%  { animation-timing-function: cubic-bezier(.42, 0, .3, 1); transform: translateY(-5px); }
      76%  { animation-timing-function: cubic-bezier(.4, 0, .35, 1); transform: translateY(2px); }
      100% { transform: translateY(0); }
    }
    @keyframes se-card-push-out {
      0%   { animation-timing-function: cubic-bezier(.3, 0, .5, 1); transform: translateY(0); }
      60%  { animation-timing-function: linear; transform: translateY(16px); }
      100% { transform: translateY(24px); }
    }
    @keyframes se-card-fade-in {
      0%   { opacity: .86; }
      100% { opacity: 1; }
    }
    @keyframes se-card-fade-out {
      0%   { opacity: 1; }
      100% { opacity: .86; }
    }
  }
}

.se-peek-body {
  max-width: 560px;
  margin: 0 auto;
  padding: 14px 14px 28px;
  display: grid;
  gap: 10px;
}

.se-peek-msg {
  padding: 12px 14px;
  border-radius: 16px;
  border: 1px solid var(--se-outline);
  background: rgba(18, 25, 34, 0.9);
  display: grid;
  gap: 6px;
}

.se-peek-msg.is-user {
  background: linear-gradient(145deg, rgba(255, 106, 26, 0.14), rgba(20, 28, 38, 0.94));
  border-color: rgba(var(--se-accent-rgb), 0.30);
}

.se-peek-role {
  font-size: 10px;
  font-weight: 750;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--se-muted);
}

.se-peek-msg.is-user .se-peek-role {
  color: var(--se-accent-soft);
}

.se-peek-text {
  font-size: 13.5px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--se-text);
}

.se-peek-tools {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 2px;
}

.se-tool-chip {
  font-size: 11px;
  font-weight: 650;
  color: var(--se-cyan);
  background: rgba(var(--se-cyan-rgb), 0.10);
  border: 1px solid rgba(var(--se-cyan-rgb), 0.24);
  border-radius: 999px;
  padding: 2px 8px;
}

.se-peek-footer {
  padding: 10px 14px calc(max(var(--se-safe-bottom, 0px), env(safe-area-inset-bottom, 0px)) + 10px);
  border-top: 1px solid var(--se-outline);
  background: rgba(10, 14, 20, 0.95);
  text-align: center;
}

.se-peek-lock-note {
  font-size: 11px;
  color: var(--se-muted);
}
        `,
      },
    },
  }),
});
