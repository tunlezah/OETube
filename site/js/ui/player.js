// The video player and its controls.
//
// The controls are our own rather than the browser's for one reason above
// all: the banners at the top and bottom of the page must stay visible.
// The browser's own full-screen button would show the bare video, so
// "full screen" here expands the whole page and stretches the player
// between the two banners.

import { h, fmtDuration, isTypingTarget, setChildren } from '../util.js';
import { icon } from '../icons.js';
import * as store from '../store.js';

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const IDLE_MS = 2500;

export function createPlayer({ onTime, onEnded, onError, onPlaying, onPause }) {
  const root = document.documentElement;
  const prefs = store.prefs();
  let pendingStart = 0;
  let wantAutoplay = false;
  let scrubbing = false;
  let idleTimer = 0;
  let destroyed = false;

  const video = h('video', {
    class: 'player-video',
    playsinline: true,
    preload: 'metadata',
    disablepictureinpicture: true,
    controlslist: 'nodownload nofullscreen noremoteplayback',
    tabindex: '-1',
  });
  video.volume = Math.min(1, Math.max(0, Number(prefs.volume) || 0));
  video.muted = Boolean(prefs.muted);

  // ---- controls ----------------------------------------------------------

  const playButton = h('button', { type: 'button', class: 'pc-btn', onclick: togglePlay });
  const muteButton = h('button', { type: 'button', class: 'pc-btn', onclick: () => { video.muted = !video.muted; } });
  const volume = h('input', { type: 'range', class: 'pc-volume', min: '0', max: '1', step: '0.05', 'aria-label': 'Volume' });
  const time = h('span', { class: 'pc-time' }, '0:00 / 0:00');
  const seek = h('input', { type: 'range', class: 'pc-seek', min: '0', max: '1000', step: '1', value: '0', 'aria-label': 'Seek' });
  const rate = h('select', { class: 'pc-rate', 'aria-label': 'Playback speed', title: 'Playback speed' },
    RATES.map((value) => h('option', { value: String(value) }, value === 1 ? 'Normal' : `${value}×`)));
  const fullButton = h('button', { type: 'button', class: 'pc-btn', onclick: toggleFullscreen });
  const controls = h('div', { class: 'player-controls' },
    seek,
    h('div', { class: 'pc-row' }, playButton, muteButton, volume, time, h('span', { class: 'pc-space' }), rate, fullButton));

  const bigPlay = h('button', { type: 'button', class: 'player-big', 'aria-label': 'Play', onclick: togglePlay }, icon('play', 44));
  const spinner = h('div', { class: 'player-spinner', hidden: true }, h('div', { class: 'spinner' }), h('div', { class: 'player-busy-text' }));
  const message = h('div', { class: 'player-message', hidden: true });
  const notice = h('div', { class: 'player-notice', hidden: true });
  const stage = h('div', { class: 'player is-paused', tabindex: '0', 'aria-label': 'Video player' },
    video, bigPlay, spinner, notice, controls, message);

  function setButton(button, iconName, label) {
    button.replaceChildren(icon(iconName, 24));
    button.title = label;
    button.setAttribute('aria-label', label);
  }

  function paint() {
    const paused = video.paused || video.ended;
    setButton(playButton, video.ended ? 'replay' : paused ? 'play' : 'pause', video.ended ? 'Replay' : paused ? 'Play (k)' : 'Pause (k)');
    bigPlay.replaceChildren(icon(video.ended ? 'replay' : 'play', 44));
    stage.classList.toggle('is-paused', paused);
    const silent = video.muted || video.volume === 0;
    setButton(muteButton, silent ? 'muted' : 'volume', silent ? 'Unmute (m)' : 'Mute (m)');
    volume.value = String(video.muted ? 0 : video.volume);
    volume.style.setProperty('--fill', `${(video.muted ? 0 : video.volume) * 100}%`);
    const full = root.classList.contains('player-fs');
    setButton(fullButton, full ? 'fullscreen-exit' : 'fullscreen', full ? 'Exit full screen (f)' : 'Full screen (f)');
  }

  function paintTime() {
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const current = video.currentTime || 0;
    time.textContent = `${fmtDuration(current)} / ${fmtDuration(duration)}`;
    if (!scrubbing) seek.value = duration ? String(Math.round((current / duration) * 1000)) : '0';
    const played = duration ? (Number(seek.value) / 10) : 0;
    let buffered = 0;
    for (let i = 0; i < video.buffered.length; i += 1) {
      if (video.buffered.start(i) <= current + 0.5) buffered = Math.max(buffered, video.buffered.end(i));
    }
    seek.style.setProperty('--played', `${played}%`);
    seek.style.setProperty('--buffered', `${duration ? Math.min(100, (buffered / duration) * 100) : 0}%`);
    seek.disabled = !duration;
  }

  // ---- behaviour ---------------------------------------------------------

  function togglePlay() {
    if (!video.currentSrc && !video.src) return;
    if (video.paused || video.ended) video.play().catch(() => {}); else video.pause();
  }

  function seekTo(seconds) {
    if (!Number.isFinite(video.duration)) return;
    video.currentTime = Math.min(Math.max(0, seconds), Math.max(0, video.duration - 0.1));
    paintTime();
  }

  function setRate(value) {
    const next = RATES.includes(value) ? value : 1;
    video.playbackRate = next;
    rate.value = String(next);
  }

  function wake() {
    stage.classList.remove('is-idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (!video.paused && !controls.contains(document.activeElement)) stage.classList.add('is-idle');
    }, IDLE_MS);
  }

  const requestFs = root.requestFullscreen || root.webkitRequestFullscreen;
  const exitFs = document.exitFullscreen || document.webkitExitFullscreen;
  const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement || null;

  function enterFullscreen() {
    root.classList.add('player-fs');
    paint();
    // Full-screen the whole page, never the bare video, so the banners stay.
    if (requestFs && !fsElement()) {
      try { Promise.resolve(requestFs.call(root)).catch(() => {}); } catch (error) { /* stay in-window */ }
    }
  }

  function leaveFullscreen() {
    root.classList.remove('player-fs');
    paint();
    if (exitFs && fsElement()) {
      try { Promise.resolve(exitFs.call(document)).catch(() => {}); } catch (error) { /* nothing to leave */ }
    }
  }

  function toggleFullscreen() {
    if (root.classList.contains('player-fs')) leaveFullscreen(); else enterFullscreen();
  }

  function onFullscreenChange() {
    const element = fsElement();
    if (!element) {
      root.classList.remove('player-fs');
      paint();
    } else if (element !== root) {
      // Something put the bare video full screen (a browser menu, say).
      Promise.resolve(exitFs.call(document)).catch(() => {}).then(() => { if (!destroyed) enterFullscreen(); });
    }
  }

  function onKey(event) {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (isTypingTarget(event.target) && event.target !== seek && event.target !== volume) return;
    if (document.querySelector('dialog[open]')) return;
    if (!message.hidden) return;
    const onControl = event.target && event.target.closest && event.target.closest('button, a, summary, select');
    const inPlayer = stage.contains(document.activeElement) || root.classList.contains('player-fs');
    const key = event.key;
    let handled = true;
    if (key === 'k' || key === 'K') togglePlay();
    else if (key === ' ' && !onControl) togglePlay();
    else if (key === 'j' || key === 'J') seekTo(video.currentTime - 10);
    else if (key === 'l' || key === 'L') seekTo(video.currentTime + 10);
    else if (key === 'ArrowLeft' && event.target !== volume) seekTo(video.currentTime - 5);
    else if (key === 'ArrowRight' && event.target !== volume) seekTo(video.currentTime + 5);
    else if (key === 'ArrowUp' && inPlayer && event.target !== seek) { video.muted = false; video.volume = Math.min(1, video.volume + 0.05); }
    else if (key === 'ArrowDown' && inPlayer && event.target !== seek) { video.volume = Math.max(0, video.volume - 0.05); }
    else if (key === 'm' || key === 'M') video.muted = !video.muted;
    else if (key === 'f' || key === 'F') toggleFullscreen();
    else if (key === 'Escape' && root.classList.contains('player-fs')) leaveFullscreen();
    else if (key === '>' || key === '<') setRate(RATES[Math.min(RATES.length - 1, Math.max(0, RATES.indexOf(video.playbackRate) + (key === '>' ? 1 : -1)))] || 1);
    else if (/^[0-9]$/.test(key) && Number.isFinite(video.duration)) seekTo((Number(key) / 10) * video.duration);
    else handled = false;
    if (handled) { event.preventDefault(); wake(); }
  }

  // ---- events ------------------------------------------------------------

  video.addEventListener('click', togglePlay);
  video.addEventListener('dblclick', toggleFullscreen);
  video.addEventListener('play', () => { paint(); wake(); });
  video.addEventListener('pause', () => { paint(); wake(); if (onPause) onPause(video.currentTime, video.duration); });
  video.addEventListener('ended', () => { paint(); stage.classList.remove('is-idle'); if (onEnded) onEnded(video.currentTime, video.duration); });
  video.addEventListener('playing', () => { spinner.hidden = true; if (onPlaying) onPlaying(); });
  video.addEventListener('waiting', () => { busy(''); });
  video.addEventListener('canplay', () => { spinner.hidden = true; });
  video.addEventListener('seeked', () => { spinner.hidden = true; paintTime(); });
  video.addEventListener('progress', paintTime);
  video.addEventListener('durationchange', paintTime);
  video.addEventListener('timeupdate', () => {
    paintTime();
    if (onTime && !video.seeking) onTime(video.currentTime, video.duration);
  });
  video.addEventListener('volumechange', () => {
    paint();
    store.setPref('volume', video.volume);
    store.setPref('muted', video.muted);
  });
  video.addEventListener('ratechange', () => { store.setPref('rate', video.playbackRate); });
  video.addEventListener('loadedmetadata', () => {
    setRate(Number(store.prefs().rate) || 1);
    if (pendingStart > 0 && Number.isFinite(video.duration) && pendingStart < video.duration - 3) {
      video.currentTime = pendingStart;
    }
    pendingStart = 0;
    paintTime();
    if (wantAutoplay) video.play().catch(() => {});
  });
  video.addEventListener('error', () => {
    spinner.hidden = true;
    if (video.getAttribute('src') && onError) onError(video.error);
  });

  seek.addEventListener('input', () => {
    scrubbing = true;
    if (Number.isFinite(video.duration)) video.currentTime = (Number(seek.value) / 1000) * video.duration;
    paintTime();
  });
  seek.addEventListener('change', () => { scrubbing = false; paintTime(); });
  volume.addEventListener('input', () => {
    video.muted = false;
    video.volume = Number(volume.value);
  });
  rate.addEventListener('change', () => setRate(Number(rate.value)));

  stage.addEventListener('mousemove', wake);
  stage.addEventListener('touchstart', wake, { passive: true });
  stage.addEventListener('focusin', wake);
  document.addEventListener('keydown', onKey);
  document.addEventListener('fullscreenchange', onFullscreenChange);
  document.addEventListener('webkitfullscreenchange', onFullscreenChange);

  function busy(text) {
    spinner.lastElementChild.textContent = text || '';
    spinner.hidden = false;
  }

  paint();
  paintTime();
  setRate(Number(prefs.rate) || 1);

  return {
    el: stage,
    video,
    get currentTime() { return video.currentTime || 0; },
    get duration() { return Number.isFinite(video.duration) ? video.duration : 0; },
    seek(seconds) { seekTo(seconds); video.play().catch(() => {}); },

    /** Start loading a source. startAt resumes; autoplay tries to start (browsers may refuse). */
    load(src, { startAt = 0, autoplay = false } = {}) {
      message.hidden = true;
      message.replaceChildren();
      pendingStart = startAt;
      wantAutoplay = autoplay;
      busy('');
      video.src = src;
      video.load();
    },

    showBusy(text) {
      message.hidden = true;
      busy(text);
    },

    /** Cover the player with an explanation and some buttons. */
    showMessage({ iconName = 'info', title, text, detail, actions = [] }) {
      spinner.hidden = true;
      video.removeAttribute('src');
      video.load();
      setChildren(message,
        h('div', { class: 'player-message-icon' }, icon(iconName, 40)),
        h('h2', null, title),
        text ? h('p', null, text) : null,
        detail ? h('p', { class: 'player-message-detail' }, detail) : null,
        h('div', { class: 'player-message-actions' }, actions.map((action) => (action.href
          ? h('a', { class: action.primary ? 'btn btn-primary' : 'btn btn-onvideo', href: action.href, target: '_blank', rel: 'noopener noreferrer' }, action.label)
          : h('button', { type: 'button', class: action.primary ? 'btn btn-primary' : 'btn btn-onvideo', onclick: action.onClick }, action.label)))));
      message.hidden = false;
      paint();
    },

    /** A small dismissible chip over the video, e.g. "Resumed at 1:23". */
    showNotice(text, actionLabel, onAction, timeout = 6000) {
      notice.replaceChildren(h('span', null, text));
      if (actionLabel) {
        notice.append(h('button', { type: 'button', class: 'link-btn', onclick: () => { notice.hidden = true; onAction(); } }, actionLabel));
      }
      notice.hidden = false;
      if (timeout) setTimeout(() => { notice.hidden = true; }, timeout);
      return () => { notice.hidden = true; };
    },

    destroy() {
      destroyed = true;
      clearTimeout(idleTimer);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
      if (root.classList.contains('player-fs')) leaveFullscreen();
      video.pause();
      video.removeAttribute('src');
      video.load();
    },
  };
}
