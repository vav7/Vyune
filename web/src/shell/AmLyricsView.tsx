/* AmLyricsView.tsx — the lyrics renderer: the real <am-lyrics> web component
 * (github.com/binimum/am-lyrics, vendored in src/vendor/am-lyrics, MPL-2.0),
 * exactly as released. It draws the word wipe, the glitchy blink and the three
 * instrumental dots, paints line-synced sheets too, scrolls the active line up
 * and blurs what is far from it. This file only
 *
 *   1. hands it our sheet as TTML (lib/amttml.ts), so it fetches nothing,
 *   2. feeds it the playhead every frame (the steered LyricClock),
 *   3. turns a tapped line into a seek, and
 *   4. restyles its header/footer chrome away — the panel has its own menu.
 */

import { createEffect, createMemo, createSignal, on, onCleanup, onMount } from 'solid-js';
import '@uimaxbai/am-lyrics/am-lyrics.js';
import { GoogleService } from '@/vendor/am-lyrics/GoogleService';
import { LyricClock } from '@/lib/clock';
import { linesToTtml } from '@/lib/amttml';
import type { LyricsLine } from '@/lib/types';
import { audio, playerStore } from '@/store/player';
import { lyricsStore } from '@/store/lyrics';

// Hide am-lyrics' own header/toolbar/footer controls while keeping exact VyuneHD
// waterfall spring, scattered word lift, font sizing, and locked container padding.
const CHROME = `
  .lyrics-header, .source-info, .version-info, .download-button, .source-switch-btn,
  .download-controls, .format-select, .lyrics-toolbar, .toolbar,
  button[aria-label*="Auto" i], button[aria-label*="Download" i],
  button[title*="Download" i], a[download], .skeleton-line,
  .lyrics-footer:has(a[href*="github"]) > *,
  button[aria-label="Toggle translation"], button[aria-label="Toggle romanization"] {
    display: none !important;
    opacity: 0 !important;
    pointer-events: none !important;
    visibility: hidden !important;
  }
  .lyrics-footer { visibility: hidden; pointer-events: none; margin: 0; padding: 0; height: 0; }
  .lyrics-container:not(.is-unsynced) {
    padding-block: calc(var(--column-height, 60vh) * 0.34) calc(var(--column-height, 60vh) * 0.66) !important;
  }
  /* Lock container vars so MV mode or compact column never triggers @container shrink! */
  .lyrics-container {
    box-sizing: border-box !important;
    height: 100%;
    overflow-y: auto;
    overflow-x: hidden !important;
    scrollbar-width: none !important;
    -ms-overflow-style: none !important;
    width: 100% !important;
    max-width: 100% !important;
    padding-inline-start: 16px !important;
    padding-inline-end: 24px !important;
    --lyrics-scroll-padding-top: 34% !important;
    --lyplus-font-size-base: var(--vy-size, clamp(40px, 3.4vw, 48px)) !important;
    --am-lyrics-line-spacing: var(--vy-spacing, 32px) !important;
    --am-lyrics-line-height: var(--vy-lh, 1.22) !important;
    --am-lyrics-background-vocal-enter-delay: 0ms;
    --am-lyrics-background-vocal-enter-duration: 500ms;
    --am-lyrics-background-vocal-exit-duration: 380ms;
    --am-lyrics-lift: 0;
    --char-rise-y: 0px;
    --am-lyrics-character-rise-peak: 0px;
    --am-lyrics-inactive-scale: 0.96;
    --am-lyrics-glow-radius: 0px;
    --am-lyrics-progression-feather: 26px;
  }
  .lyrics-container::-webkit-scrollbar {
    display: none !important;
    width: 0 !important;
    height: 0 !important;
  }
  :host([data-compact]) .lyrics-container {
    padding-inline-start: 14px !important;
    padding-inline-end: 16px !important;
  }
  .lyrics-word.glowing,
  .lyrics-word.char-rise,
  .lyrics-word.growable {
    --am-lyrics-lift: 0 !important;
    text-shadow: none !important;
  }

  /* ---- Unified Apple Music lyric typography (exact VyuneHD match) ---- */
  :host, *, .lyrics-container, .lyrics-line, .lyrics-syllable, .lyrics-word, .lyrics-translation-container, span.char, span.word {
    font-family: var(--font-lyrics) !important;
    font-optical-sizing: auto !important;
    font-synthesis: none !important;
    text-rendering: optimizeLegibility !important;
    -webkit-font-smoothing: antialiased !important;
    -moz-osx-font-smoothing: grayscale !important;
  }
  .lyrics-line, .lyrics-syllable, .lyrics-word, span.char, span.word {
    font-weight: 700 !important;
  }
  :host {
    --am-lyrics-highlight-color: #ffffff;
    --lyplus-text-primary: #ffffff;
    /* Crisp translucent white for all unsung/inactive lyrics across every provider */
    --lyplus-text-secondary: rgba(255, 255, 255, 0.55);
    --am-lyrics-highlight-surface: transparent !important;
  }
  .lyrics-line.active,
  .lyrics-line.active .lyrics-word,
  .lyrics-line.active span.word,
  .lyrics-line.active span.char {
    color: #ffffff !important;
    text-shadow: none !important;
  }
  /* Remove cheap rectangular highlight background box behind active lines */
  .lyrics-line::before,
  .lyrics-line.active::before {
    display: none !important;
    content: none !important;
    background: transparent !important;
    opacity: 0 !important;
  }
  /* Three instrumental gap dots: calm, stationary, strictly horizontal with clear breathing room */
  .lyrics-gap,
  .lyrics-line.lyrics-gap,
  .lyrics-gap-container {
    display: flex !important;
    flex-direction: row !important;
    align-items: center !important;
    flex-wrap: nowrap !important;
    white-space: nowrap !important;
    width: auto !important;
    min-width: 0 !important;
    padding-block: 14px !important;
    margin-block: 8px 26px !important;
  }
  .lyrics-gap .main-vocal-container {
    transform: none !important;
    animation: none !important;
    transition: opacity 0.3s ease !important;
  }
  .lyrics-gap .lyrics-word,
  .lyrics-line.lyrics-gap .lyrics-word,
  .lyrics-gap-container .lyrics-word {
    display: inline-flex !important;
    flex-direction: row !important;
    align-items: center !important;
    flex-wrap: nowrap !important;
    white-space: nowrap !important;
  }
  .lyrics-gap .lyrics-syllable,
  .lyrics-line.lyrics-gap .lyrics-syllable,
  .lyrics-gap-container .lyrics-syllable {
    width: 18px !important;
    height: 18px !important;
    min-width: 18px !important;
    min-height: 18px !important;
    max-width: 18px !important;
    max-height: 18px !important;
    aspect-ratio: 1 / 1 !important;
    border-radius: 50% !important;
    padding: 0 !important;
    padding-block: 0 !important;
    margin-block: 0 !important;
    margin-inline: 6px !important;
    -webkit-mask-image: none !important;
    mask-image: none !important;
    flex-shrink: 0 !important;
    display: inline-block !important;
    box-sizing: border-box !important;
    transform: none !important;
    animation: none !important;
  }
  :host, :host *, .lyrics-container, .lyrics-line, .lyrics-line-container, .main-vocal-container {
    box-sizing: border-box !important;
  }
  .lyrics-container {
    width: 100% !important;
    max-width: 100% !important;
    padding-inline-start: 16px !important;
    padding-inline-end: 24px !important;
    box-sizing: border-box !important;
    overflow-x: visible !important;
  }
  .lyrics-line {
    box-sizing: border-box !important;
    width: 100% !important;
    max-width: 100% !important;
    text-rendering: optimizeLegibility;
    font-kerning: normal;
    letter-spacing: -0.022em !important;
    line-height: var(--vy-lh, 1.22) !important;
    margin-block-end: var(--vy-spacing, 32px) !important;
    --am-lyrics-highlight-radius: 20px;
    will-change: translate, opacity;
    text-wrap: pretty !important;
    contain: none !important;
    overflow: visible !important;
    word-break: normal !important;
    overflow-wrap: normal !important;
  }
  .lyrics-line:not(.singer-right) {
    padding-inline-start: 0 !important;
    padding-inline-end: 28px !important;
  }
  :host([data-compact]) .lyrics-container {
    padding-inline-start: 14px !important;
    padding-inline-end: 16px !important;
  }
  :host([data-compact]) .lyrics-line {
    margin-block-end: 24px !important;
  }
  :host([data-compact]) .lyrics-line:not(.singer-right) {
    padding-inline-end: 10px !important;
  }
  :host([data-compact]) .lyrics-container.has-duet-lines .lyrics-line.singer-left {
    padding-inline-end: 14% !important;
  }
  :host([data-compact]) .lyrics-container.has-duet-lines .lyrics-line.singer-right {
    padding-inline-start: 14% !important;
  }
  /* ---- Unified Apple Music line state (identical across word-synced, line-synced, and all providers) ---- */
  .lyrics-line {
    transition:
      opacity 0.42s cubic-bezier(0.22, 1, 0.36, 1),
      transform 0.5s cubic-bezier(0.22, 1, 0.36, 1),
      scale 0.5s cubic-bezier(0.22, 1, 0.36, 1),
      filter 0.42s ease !important;
  }
  .lyrics-line.active {
    opacity: 1 !important;
    scale: 1 !important;
    filter: none !important;
  }
  .lyrics-line:not(.active) {
    scale: 0.96 !important;
  }
  /* ---- Honest Line-Synced Lyrics (same smooth glide & brightness curve as word-synced, no fake wipe) ---- */
  .lyrics-syllable.line-synced,
  .lyrics-line .lyrics-syllable.line-synced,
  .lyrics-line.active .lyrics-syllable.line-synced,
  .lyrics-line.pre-active .lyrics-syllable.line-synced {
    -webkit-mask-image: none !important;
    mask-image: none !important;
    background-image: none !important;
    background: transparent !important;
    animation: none !important;
    transform: none !important;
    -webkit-text-fill-color: initial !important;
  }
  .lyrics-line.active .lyrics-syllable.line-synced {
    color: #ffffff !important;
    opacity: 1 !important;
    transition: color 0.42s cubic-bezier(0.22, 1, 0.36, 1) !important;
  }
  .lyrics-line:not(.active) .lyrics-syllable.line-synced {
    color: rgba(255, 255, 255, 0.55) !important;
    opacity: 1 !important;
    transition: color 0.42s cubic-bezier(0.22, 1, 0.36, 1) !important;
  }
  /* Duet songs: align the other singer's voice clearly to the right side */
  .lyrics-line.singer-right,
  .lyrics-container .lyrics-line.singer-right,
  .lyrics-container.has-duet-lines .lyrics-line.singer-right {
    text-align: right !important;
    text-align: end !important;
    padding-inline-start: 22% !important;
    padding-inline-end: 8px !important;
  }
  .lyrics-line.singer-right .lyrics-line-container,
  .lyrics-line.singer-right .main-vocal-container {
    text-align: right !important;
    text-align: end !important;
    transform-origin: right center !important;
  }
  .lyrics-line.singer-right .background-vocal-container,
  .lyrics-line.singer-right .background-vocal-wrap {
    text-align: right !important;
    text-align: end !important;
    margin-left: auto !important;
    margin-right: 0 !important;
    transform-origin: right center !important;
  }
  .lyrics-container.has-duet-lines .lyrics-line.singer-left {
    padding-inline-end: 22% !important;
    padding-inline-start: 0 !important;
    text-align: left !important;
    text-align: start !important;
  }
  .lyrics-line-container,
  .main-vocal-container {
    box-sizing: border-box !important;
    width: 100% !important;
    max-width: 100% !important;
    overflow: visible !important;
    overflow-wrap: normal !important;
    word-break: normal !important;
  }
  .lyrics-word,
  .lyrics-word.allow-break {
    display: inline !important;
    max-width: 100% !important;
    box-sizing: border-box !important;
    white-space: normal !important;
    word-break: keep-all !important;
    overflow-wrap: normal !important;
  }
  .lyrics-translation-container {
    color: rgba(255, 255, 255, 0.45) !important;
    font-size: 0.54em !important;
    font-weight: 600 !important;
    margin-top: 4px !important;
    line-height: 1.3 !important;
    letter-spacing: -0.01em !important;
    transition: color 0.35s ease, opacity 0.35s ease !important;
  }
  .lyrics-line.active .lyrics-translation-container {
    color: rgba(255, 255, 255, 0.78) !important;
  }
  .lyrics-line::before { corner-shape: squircle; }
  /* Scope vertical glyph headroom to main vocals only so background adlibs aren't clipped or shifted. */
  .lyrics-line:not(.lyrics-gap) .main-vocal-container .lyrics-syllable,
  .lyrics-line:not(.lyrics-gap) .main-vocal-container .lyrics-syllable span.char {
    padding-block: 0.34em 0.26em;
    margin-block: -0.34em -0.26em;
  }
  /* Ligatures & Indic shaping stay intact while matching English smooth line glide/scale/wipe transitions exactly. */
  :host([data-shaping]) .lyrics-line {
    font-variant-ligatures: normal !important;
    font-feature-settings: normal !important;
    letter-spacing: 0 !important;
    word-spacing: 0.03em !important;
    transition:
      opacity 0.42s cubic-bezier(0.22, 1, 0.36, 1),
      transform 0.5s cubic-bezier(0.22, 1, 0.36, 1),
      scale 0.5s cubic-bezier(0.22, 1, 0.36, 1),
      filter 0.42s ease !important;
  }
  :host([data-shaping]) .lyrics-syllable,
  :host([data-shaping]) .lyrics-syllable span.char,
  :host([data-shaping]) .lyrics-syllable span.char-motion {
    font-variant-ligatures: normal !important;
    font-feature-settings: normal !important;
    letter-spacing: 0 !important;
    word-spacing: 0.03em !important;
    transition:
      opacity 0.38s cubic-bezier(0.22, 1, 0.36, 1),
      color 0.38s cubic-bezier(0.22, 1, 0.36, 1) !important;
  }
  /* The romanised / translated sub-lines get the same care. */
  .lyrics-syllable.transliteration, .translation, .romanization { text-rendering: optimizeLegibility; }
`;

/** Scripts whose vowel signs and conjuncts need a taller line and unbroken shaping. */
const SHAPING = /[\u0900-\u0dff\u0e00-\u0fff\u1000-\u109f\u1780-\u17ff]/;

/** The members of the element this wrapper sets that its public typings keep private. */
type AmElement = HTMLElement & {
  ttml?: string;
  currentTime: number;
  paused: boolean;
  interpolate: boolean;
  autoScroll: boolean;
  autoSnapAfterScroll: boolean;
  noAutoAlternates: boolean;
  highlightColor: string;
  fontFamily?: string;
  songDurationMs?: number;
  showRomanization: boolean;
  showTranslation: boolean;
  lineMotion?: 'staggered' | 'uniform' | 'instant';
  noBlur?: boolean;
  updateComplete: Promise<boolean>;
};

export function AmLyricsView(props: {
  lines: LyricsLine[];
  full: boolean;
  fontFamily: string;
  translation: boolean;
  romanization: boolean;
  source?: string;
}) {
  let host!: HTMLDivElement;
  let el: AmElement | null = null;
  let frame = 0;
  let still = 0;
  let lastMs = Number.NaN;
  let discontinuity = 0;
  let currentTrackId: string | null = null;
  const clock = new LyricClock(0);

  const [enrichedLines, setEnrichedLines] = createSignal<LyricsLine[] | null>(null);
  const effectiveLines = () => enrichedLines() ?? props.lines;
  const ttml = createMemo(() =>
    linesToTtml(effectiveLines(), {
      translation: !props.full && props.translation,
      romanization: !props.full && props.romanization,
      youtube: /youtube/i.test(props.source || ''),
    }),
  );

  const isMostlyLatin = (list: LyricsLine[]) => {
    const sample = list
      .filter((l) => !l.section)
      .slice(0, 12)
      .map((l) => l.text.map((s) => s.text).join(''))
      .join(' ')
      .trim();
    if (!sample) return true;
    const latin = (sample.match(/[A-Za-z]/g) || []).length;
    const letters = (sample.match(/\p{L}/gu) || []).length;
    return letters > 0 && latin / letters > 0.85;
  };

  // Enrich lines with accurate line-locked translation/romanization when toggled on in panel mode
  createEffect(() => {
    const base = props.lines;
    const wantTrans = props.translation && !props.full;
    const wantRoman = props.romanization && !props.full;
    let cancelled = false;

    if (!base.length || (!wantTrans && !wantRoman)) {
      setEnrichedLines(null);
      return;
    }

    const skipEnglishTrans = isMostlyLatin(base);
    const needsTrans = wantTrans && !skipEnglishTrans && base.some((l) => !l.section && !l.translation && l.text?.some((s) => s.text?.trim()));
    const needsRoman = wantRoman && !skipEnglishTrans && base.some((l) => !l.section && !l.romanizedText && l.text?.some((s) => s.text?.trim()));

    if (!needsTrans && !needsRoman) {
      setEnrichedLines(null);
      return;
    }

    void (async () => {
      let next = base;
      if (needsTrans) {
        const lineTexts = next.map((l) => (l.section ? '' : l.text.map((s) => s.text).join('').trim()));
        const translated = await GoogleService.translate(lineTexts, 'en').catch(() => null);
        if (cancelled) return;
        if (Array.isArray(translated)) {
          next = next.map((l, i) => {
            const orig = lineTexts[i]?.toLowerCase() || '';
            const tr = (translated[i] || '').trim();
            if (l.translation || !tr || tr.toLowerCase() === orig) return l;
            return { ...l, translation: tr };
          });
        }
      }
      if (needsRoman) {
        const romanInput = next.map((l) => ({
          text: l.text.map((s) => ({ text: s.text, romanizedText: s.romanizedText })),
          romanizedText: l.romanizedText,
          isWordSynced: l.text.length > 1,
        }));
        const romanized = await GoogleService.romanize(romanInput).catch(() => null);
        if (cancelled) return;
        if (Array.isArray(romanized)) {
          next = next.map((l, i) =>
            l.romanizedText || !romanized[i]?.romanizedText ? l : { ...l, romanizedText: romanized[i].romanizedText },
          );
        }
      }
      if (!cancelled) setEnrichedLines(next);
    })();

    onCleanup(() => {
      cancelled = true;
    });
  });

  const apply = () => {
    if (!el) return;
    el.showRomanization = !props.full && props.romanization;
    el.showTranslation = !props.full && props.translation;
  };

  const tick = () => {
    frame = 0;
    if (!el) return;
    const now = performance.now();
    const effectiveLead = 140 + (lyricsStore.syncOffsetMs || 0);
    const audioMs = Math.max(0, Math.trunc(audio.currentTime * 1000) + effectiveLead);
    const ms = clock.frame(now, audioMs, now, discontinuity);
    if (ms !== lastMs) el.currentTime = ms;
    // Sleep when paused and nothing is changing; any transport event wakes it.
    still = audio.paused && ms === lastMs ? still + 1 : 0;
    lastMs = ms;
    if (still < 4) frame = requestAnimationFrame(tick);
  };
  const wake = () => {
    still = 0;
    if (!frame) {
      clock.restart();
      frame = requestAnimationFrame(tick);
    }
  };
  const onJump = () => {
    discontinuity++;
    wake();
  };

  let resizeObserver: ResizeObserver | null = null;

  const applyChromeSheet = (node: AmElement) => {
    const root = node.shadowRoot;
    if (!root) return false;
    if ((root as ShadowRoot & { __vyChrome?: boolean }).__vyChrome) return true;
    (root as ShadowRoot & { __vyChrome?: boolean }).__vyChrome = true;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CHROME);
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
    return true;
  };

  const mount = () => {
    currentTrackId = playerStore.current?.id || null;
    resizeObserver?.disconnect();
    resizeObserver = null;
    el?.remove();
    const next = document.createElement('am-lyrics') as AmElement;
    next.noAutoAlternates = true; // nothing is generated or fetched behind our sheet
    next.highlightColor = '#ffffff';
    next.fontFamily = props.fontFamily;
    next.paused = !playerStore.playing;
    next.interpolate = true;
    next.autoScroll = true;
    next.autoSnapAfterScroll = true;
    next.lineMotion = 'uniform';
    next.noBlur = false;
    next.songDurationMs = Math.round((playerStore.current?.duration || 0) * 1000) || undefined;
    const shaping = props.lines.some((line) => line.text.some((syllable) => SHAPING.test(syllable.text)));
    if (shaping) next.setAttribute('data-shaping', '');
    if (!props.full) next.setAttribute('data-compact', '');
    const spacing = shaping ? 30 : props.full ? 32 : 24;
    const size = props.full
      ? 'clamp(40px, 3.4vw, 48px)'
      : '28px';
    const lh = shaping ? 1.38 : 1.22;
    next.style.cssText = `display:block;width:100%;height:100%;font-family:${props.fontFamily};--lyplus-font-family:${props.fontFamily};--vy-size:${size};--vy-spacing:${spacing}px;--vy-lh:${lh};--lyplus-font-size-base:${size};--am-lyrics-line-height:${lh};--am-lyrics-line-spacing:${spacing}px;--lyrics-scroll-padding-top:34%;`;
    next.showRomanization = !props.full && props.romanization;
    next.showTranslation = !props.full && props.translation;
    next.ttml = ttml();
    next.addEventListener('line-click', (event) => {
      const at = (event as CustomEvent<{ timestamp: number }>).detail?.timestamp;
      if (typeof at !== 'number') return;
      playerStore.seek(at / 1000);
      if (audio.paused) void audio.play().catch(() => {});
      onJump();
    });
    host.appendChild(next);
    el = next;
    applyChromeSheet(next);
    resizeObserver = new ResizeObserver(() => {
      next.style.setProperty('--column-height', `${next.clientHeight}px`);
    });
    resizeObserver.observe(next);
    void next.updateComplete.then(() => {
      if (el !== next) return;
      next.style.setProperty('--column-height', `${next.clientHeight}px`);
      applyChromeSheet(next);
      apply();
    });
    lastMs = Number.NaN;
    wake();
  };

  createEffect(() => {
    const playing = playerStore.playing;
    if (el) el.paused = !playing;
  });

  onMount(() => {
    mount();
    const events = ['play', 'playing', 'pause', 'waiting', 'ratechange', 'timeupdate'] as const;
    for (const name of events) audio.addEventListener(name, wake);
    audio.addEventListener('seeking', onJump);
    audio.addEventListener('seeked', onJump);
    onCleanup(() => {
      for (const name of events) audio.removeEventListener(name, wake);
      audio.removeEventListener('seeking', onJump);
      audio.removeEventListener('seeked', onJump);
      if (frame) cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      resizeObserver = null;
      el?.remove();
      el = null;
    });
  });

  // In-place TTML upgrade for the same track keeps clock continuity and identical motion across providers.
  createEffect(
    on(ttml, (nextTtml) => {
      if (!el) return;
      const trackId = playerStore.current?.id || null;
      if (trackId && trackId === currentTrackId) {
        const shaping = effectiveLines().some((line) => line.text.some((syllable) => SHAPING.test(syllable.text)));
        if (shaping) el.setAttribute('data-shaping', '');
        else el.removeAttribute('data-shaping');
        el.lineMotion = 'uniform';
        el.ttml = nextTtml;
        applyChromeSheet(el);
        wake();
      } else {
        mount();
      }
    }, { defer: true })
  );

  // Full remount when the playing song changes
  createEffect(
    on(() => playerStore.current?.id, (newId) => {
      if (el && newId !== currentTrackId) {
        mount();
      }
    }, { defer: true })
  );
  createEffect(on([() => props.translation, () => props.romanization], apply, { defer: true }));
  // When user adjusts lyrics timing offset (+50ms / -50ms / reset), immediately force clock jump & redraw
  createEffect(on(() => lyricsStore.syncOffsetMs, () => {
    discontinuity++;
    lastMs = Number.NaN;
    wake();
  }, { defer: true }));

  return <div ref={host} class="am-lyrics-host h-full min-h-0 w-full flex-1" />;
}
