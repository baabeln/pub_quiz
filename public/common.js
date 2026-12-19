export const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
// Shapes as well as colours, so the tiles still read for colour-blind players.
export const SHAPES = ['▲', '◆', '●', '■', '★', '⬢'];

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    // CSSOM rather than the style attribute, which the Content-Security-Policy blocks.
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected') el[k] = Boolean(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function clear(el, ...children) {
  el.replaceChildren(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

export async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : await res.text();
  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

/**
 * Live state over Server-Sent Events. The server's clock is the only one that matters
 * for countdowns, so each message carries serverNow and we keep the offset.
 */
export function subscribe(url, onState, onStatus = () => {}) {
  let es;
  let closed = false;
  let offset = 0;
  const open = () => {
    es = new EventSource(url);
    es.addEventListener('state', (ev) => {
      const state = JSON.parse(ev.data);
      offset = state.serverNow - Date.now();
      onStatus('live');
      onState(state);
    });
    es.addEventListener('error', () => {
      if (closed) return;
      onStatus('reconnecting');
      // EventSource retries by itself unless the server answered with an error status.
      if (es.readyState === EventSource.CLOSED) setTimeout(() => !closed && open(), 2000);
    });
  };
  open();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && es.readyState === EventSource.CLOSED && !closed) open();
  });
  return {
    serverNow: () => Date.now() + offset,
    reconnect() {
      es.close();
      open();
    },
    close() {
      closed = true;
      es.close();
    },
  };
}

/** Calls render(secondsLeft, fraction) every animation frame until stopped. */
export function countdown(startedAt, endsAt, serverNow, render) {
  let raf = 0;
  let last = null;
  const total = Math.max(1, endsAt - startedAt);
  const tick = () => {
    const left = Math.max(0, endsAt - serverNow());
    const secs = Math.ceil(left / 1000);
    render(secs, left / total, secs !== last);
    last = secs;
    if (left > 0) raf = requestAnimationFrame(tick);
  };
  tick();
  return () => cancelAnimationFrame(raf);
}

export function getCookie(name) {
  for (const part of document.cookie.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) {
      try {
        return decodeURIComponent(v.join('='));
      } catch {
        return v.join('=');
      }
    }
  }
  return null;
}

export const TYPE_LABELS = {
  multiple_choice: 'Multiple choice',
  true_false: 'True / False',
  multi_select: 'Select all that apply',
};

export function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

export function movement(rank, prevRank) {
  if (!prevRank || prevRank === rank) return { cls: 'same', text: '–' };
  return prevRank > rank ? { cls: 'up', text: `▲${prevRank - rank}` } : { cls: 'down', text: `▼${rank - prevRank}` };
}
