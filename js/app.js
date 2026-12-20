/* Hometown Happenings — app
 *
 * Views: Happenings (feed per town), My towns, People (lookup & follow),
 * Sources (calendar/feed URLs with a self-check). Everything lives on the
 * Worker; this file only renders and calls api.* (js/api.js).
 */
'use strict';

const APP_VERSION = '0.9.2';

// ── Helpers ───────────────────────────────────────────────────────
const $   = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const main = () => $('main');
const initials = u => (u.displayName || u.handle || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
const browserTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return ''; } };
// Times show in the town's own time zone (when known), so a Springfield
// event reads the same wherever you are.
function parts(t, tz) {
  const o = { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' };
  let p; try { p = new Intl.DateTimeFormat('en-US', { ...o, timeZone: tz || undefined }).formatToParts(new Date(t)); } catch { p = new Intl.DateTimeFormat('en-US', o).formatToParts(new Date(t)); }
  const g = k => +p.find(x => x.type === k).value;
  return { y: g('year'), m: g('month'), d: g('day'), h: g('hour') % 24, mi: g('minute') };
}
// Wall-clock time in tz → epoch ms.
function zoned(y, m, d, h, mi, tz) {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  if (!tz) return new Date(y, m - 1, d, h, mi).getTime();
  const off = t => { const p = parts(t, tz); return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi) - Math.floor(t / 60000) * 60000; };
  const t1 = guess - off(guess);
  return guess - off(t1);
}
// Same rule as the Worker: an event is over at its end time, or 1 hour after a
// timed start / end of day for all-day events when it has no end time.
const effectiveEnd = ev => ev.endsAt || ev.startsAt + (ev.allDay ? 86400e3 : 3600e3);
const dayKey = (t, tz) => { const p = parts(t, tz); return `${p.y}-${p.m}-${p.d}`; };

const state = {
  view: store.get('view') || 'feed',
  user: store.json('user'),
  towns: [],
  townFilter: store.get('lastTown') || '',
  events: [],
  editing: null,      // event being edited
  reporting: null,    // event being reported
  googleClientId: '',
};

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
}
function banner(msg) { const b = $('banner'); b.textContent = msg || ''; b.hidden = !msg; }
function errMsg(e) { return e?.message || 'Something went wrong'; }

function fmtTime(t, tz) {
  try { return new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: tz || undefined }); }
  catch { return new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
}
function fmtDayHead(t, tz) {
  const p = parts(t, tz), n = parts(Date.now(), tz);
  const diff = Math.round((Date.UTC(p.y, p.m - 1, p.d) - Date.UTC(n.y, n.m - 1, n.d)) / 86400e3);
  const d = new Date(Date.UTC(p.y, p.m - 1, p.d, 12));
  const rel = diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff > 1 && diff < 7 ? 'This week' : '';
  return { label: d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' }), rel, today: diff === 0 };
}

async function withBusy(btn, fn) {
  const was = btn?.disabled;
  if (btn) btn.disabled = true;
  try { return await fn(); } finally { if (btn) btn.disabled = was; }
}

// ── Boot ──────────────────────────────────────────────────────────
async function boot() {
  document.querySelectorAll('dialog [data-close]').forEach(b => b.addEventListener('click', () => b.closest('dialog').close()));
  // Tapping the dimmed backdrop closes a dialog.
  document.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d) d.close(); }));
  $('nav').addEventListener('click', e => { const b = e.target.closest('button[data-view]'); if (b) go(b.dataset.view); });
  $('btnSettings').addEventListener('click', () => openSettings());
  applyLook();
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyLook);
  $('eventForm').addEventListener('submit', saveEvent);
  $('eventForm').allDay.addEventListener('change', e => {
    $('eventForm').start.disabled = $('eventForm').end.disabled = e.target.checked;
  });
  $('reportForm').addEventListener('submit', sendReport);
  window.addEventListener('hh-signed-out', () => { state.user = null; toast('Signed out'); render(); });

  if (!api.base() || !api.signedIn()) return renderWelcome();
  try {
    const { user } = await api.get('/me');
    state.user = user; store.set('user', JSON.stringify(user));
  } catch (e) {
    if (e.status === 0) banner(errMsg(e));
    if (!api.signedIn()) return renderWelcome();
  }
  render();
}

function go(view) {
  state.view = view; store.set('view', view);
  render();
  window.scrollTo({ top: 0 });
}

async function render() {
  if (!api.signedIn()) return renderWelcome();
  $('nav').hidden = false; $('btnSettings').hidden = false;
  $('kicker').textContent = state.user ? `@${state.user.handle}` : 'Community calendar';
  document.querySelectorAll('#nav button').forEach(b => b.setAttribute('aria-current', String(b.dataset.view === state.view)));
  ({ feed: renderFeed, towns: renderTowns, people: renderPeople, sources: renderSources }[state.view] || renderFeed)();
}

async function loadTowns() {
  const { towns } = await api.get('/me/towns');
  state.towns = towns;
  if (state.townFilter && !towns.some(t => t.id === state.townFilter)) state.townFilter = '';
  return towns;
}

// ══════════════════════════════════════════════════════════════════
// Welcome / sign-in
// ══════════════════════════════════════════════════════════════════

function renderWelcome() {
  $('nav').hidden = true; $('btnSettings').hidden = true;
  $('kicker').textContent = 'Community calendar';
  const worker = api.base();
  main().innerHTML = `
    <div class="welcome">
      <p class="lede">What's going on around town, from you and the people you follow.</p>
      <p class="muted">Add your towns, post happenings, plug in the town calendar, and follow friends so their finds show up in your list.</p>

      <section class="panel">
        <h2>1. Your server</h2>
        <form id="workerForm" class="inline-form">
          <label>Worker URL <input name="url" type="url" required placeholder="https://hometown-worker.you.workers.dev" value="${esc(worker)}"></label>
          <button class="btn" type="submit">${worker ? 'Change' : 'Connect'}</button>
        </form>
        <p class="muted" id="workerStatus">${worker ? 'Connected.' : 'Paste the address of your Cloudflare Worker (see the README).'}</p>
      </section>

      <section class="panel" ${worker ? '' : 'hidden'} id="accountPanel">
        <h2>2. Your account</h2>
        <div class="choice">
          <div>
            <h3>New here</h3>
            <form id="registerForm">
              <label>Handle <input name="handle" required pattern="[A-Za-z0-9_]{3,24}" maxlength="24" autocapitalize="off" spellcheck="false" placeholder="chris_r"></label>
              <label>Display name <input name="displayName" maxlength="50" placeholder="Chris"></label>
              <button class="btn primary" type="submit">Create account</button>
            </form>
          </div>
          <div>
            <h3>Been here before</h3>
            <form id="signinForm">
              <label>Account token <input name="accountToken" required autocapitalize="off" spellcheck="false" placeholder="From Settings on your other device"></label>
              <button class="btn" type="submit">Sign in with token</button>
            </form>
            <div id="googleWrap" hidden>
              <p class="muted" style="margin:14px 0 6px">or</p>
              <div id="gsiButton"></div>
            </div>
          </div>
        </div>
        <p class="form-error" id="welcomeError" hidden></p>
      </section>
    </div>`;

  $('workerForm').addEventListener('submit', async e => {
    e.preventDefault();
    let url = e.target.url.value.trim().replace(/\/+$/, '');
    const status = $('workerStatus');
    status.textContent = 'Checking…';
    try {
      const r = await fetch(url + '/ping'); const j = await r.json();
      if (j.app !== 'hometown-happenings') throw new Error();
      store.set('worker', url);
      status.textContent = 'Connected.';
      renderWelcome();
    } catch { status.textContent = "That address didn't answer like a Hometown Happenings Worker."; }
  });

  if (!worker) return;
  const showErr = m => { const el = $('welcomeError'); el.textContent = m; el.hidden = !m; };

  $('registerForm').addEventListener('submit', async e => {
    e.preventDefault(); showErr('');
    const f = e.target;
    await withBusy(f.querySelector('button'), async () => {
      try {
        const r = await api.post('/auth/token/register', { handle: f.handle.value, displayName: f.displayName.value });
        api.saveSession(r); state.user = r.user;
        state.view = 'towns';
        render();
        showTokenOnce(r.accountToken);
      } catch (err) { showErr(errMsg(err)); }
    });
  });

  $('signinForm').addEventListener('submit', async e => {
    e.preventDefault(); showErr('');
    const f = e.target;
    await withBusy(f.querySelector('button'), async () => {
      try {
        const tok = f.accountToken.value.trim();
        const r = await api.post('/auth/token/signin', { accountToken: tok });
        api.saveSession({ ...r, accountToken: tok }); state.user = r.user;
        render();
      } catch (err) { showErr(errMsg(err)); }
    });
  });

  setupGoogle(showErr);
}

function showTokenOnce(token) {
  openSettings('account');
  toast('Account created. Save your account token.');
}

async function setupGoogle(showErr) {
  try {
    const cfg = await api.get('/auth/config');
    state.googleClientId = cfg.googleClientId || '';
  } catch { return; }
  if (!state.googleClientId) return;
  const init = () => {
    if (!window.google?.accounts?.id) return;
    google.accounts.id.initialize({ client_id: state.googleClientId, callback: r => googleSignIn(r.credential, showErr) });
    $('googleWrap').hidden = false;
    google.accounts.id.renderButton($('gsiButton'), { theme: 'outline', size: 'large', text: 'signin_with', shape: 'pill' });
  };
  window.gisReady ? init() : window.addEventListener('gis-ready', init, { once: true });
}

async function googleSignIn(idToken, showErr) {
  try {
    const r = await api.post('/auth/google', { idToken });
    if (r.needsHandle) {
      const d = $('dlgHandle'), f = $('handleForm');
      f.handle.value = r.suggested || ''; f.displayName.value = r.displayName || '';
      $('handleError').hidden = true;
      f.onsubmit = async e => {
        e.preventDefault();
        try {
          const r2 = await api.post('/auth/google', { idToken, handle: f.handle.value, displayName: f.displayName.value });
          d.close(); api.saveSession(r2); state.user = r2.user; state.view = 'towns'; render();
        } catch (err) {
          $('handleError').textContent = err.status === 401 ? 'Google sign-in expired. Try again.' : errMsg(err);
          $('handleError').hidden = false;
        }
      };
      d.showModal();
      return;
    }
    api.saveSession(r); state.user = r.user; render();
  } catch (err) { showErr(errMsg(err)); }
}

// ══════════════════════════════════════════════════════════════════
// Happenings feed
// ══════════════════════════════════════════════════════════════════

async function renderFeed() {
  main().innerHTML = `<div class="chips" id="townChips"></div><div id="feed"><p class="muted">Loading…</p></div>
    <button class="btn primary fab" id="btnAdd" type="button">+ Add a happening</button>`;
  $('btnAdd').addEventListener('click', () => openEventForm());
  try { await loadTowns(); } catch (e) { $('feed').innerHTML = `<p class="form-error">${esc(errMsg(e))}</p>`; return; }

  if (!state.towns.length) {
    $('btnAdd').hidden = true;
    $('feed').innerHTML = `<div class="empty"><h3>No towns yet</h3><p>Add the towns you care about, then happenings from you and the people you follow show up here.</p>
      <button class="btn primary" type="button" onclick="go('towns')">Add a town</button></div>`;
    return;
  }

  const chips = [{ id: '', label: 'All my towns' }, ...state.towns.map(t => ({ id: t.id, label: t.name }))];
  $('townChips').innerHTML = state.towns.length > 1 ? chips.map(c =>
    `<button class="chip" type="button" data-town="${esc(c.id)}" aria-pressed="${c.id === state.townFilter}">${esc(c.label)}</button>`).join('') : '';
  $('townChips').onclick = e => {
    const b = e.target.closest('[data-town]'); if (!b) return;
    state.townFilter = b.dataset.town; store.set('lastTown', state.townFilter || null);
    renderFeed();
  };
  await loadFeed();
}

async function loadFeed() {
  const el = $('feed');
  try {
    const q = state.townFilter ? `?town=${encodeURIComponent(state.townFilter)}` : '';
    const { events } = await api.get('/feed' + q);
    state.events = events;
    state.feedLoadedAt = Date.now();
  } catch (e) { el.innerHTML = `<p class="form-error">${esc(errMsg(e))}</p>`; return; }

  renderFeedList();
}

// Re-run on a timer too, so events that end while the page is open drop off.
function renderFeedList() {
  const el = $('feed');
  if (!el) return;
  state.events = state.events.filter(ev => effectiveEnd(ev) >= Date.now());
  if (!state.events.length) {
    el.innerHTML = `<div class="empty"><h3>Nothing on the calendar yet</h3>
      <p>Add a happening, plug in the town's calendar under <a href="#" onclick="go('sources');return false">Sources</a>, or <a href="#" onclick="go('people');return false">follow</a> friends who live nearby.</p></div>`;
    return;
  }
  // One town (or a town chip picked): a single list grouped by day.
  // All towns: a section per town, each with its next few events grouped by
  // day and a "See all" button that switches to that town's chip.
  const grouped = state.towns.length > 1 && !state.townFilter;
  let html = '';
  if (!grouped) html = dayGroups(state.events);
  else {
    for (const t of state.towns) {
      const evs = state.events.filter(ev => ev.townId === t.id);
      const more = evs.length - TOWN_PREVIEW;
      html += `<section class="town-group">
        <div class="town-head"><h2>${esc(t.label)}</h2><span class="muted">${evs.length ? `${evs.length} coming up` : 'Nothing coming up'}</span></div>
        ${evs.length ? dayGroups(evs.slice(0, TOWN_PREVIEW)) : '<p class="muted town-empty">Nothing on the calendar here yet.</p>'}
        ${more > 0 ? `<button class="btn small town-more" type="button" data-town="${esc(t.id)}">See all ${evs.length} in ${esc(t.name)}</button>` : ''}
      </section>`;
    }
  }
  el.innerHTML = html;
  el.onclick = onFeedClick;
  el.onkeydown = e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.event')) { e.preventDefault(); onFeedClick(e); } };
}

const TOWN_PREVIEW = 5;   // events shown per town in the All-towns view

function dayGroups(events) {
  let html = '', lastDay = '';
  for (const ev of events) {
    const startDay = ev.startsAt < Date.now() ? Date.now() : ev.startsAt;   // in progress → today
    const k = dayKey(startDay, ev.townTz);
    const h = fmtDayHead(startDay, ev.townTz);
    if (k !== lastDay) {
      html += `<div class="day"><h3>${esc(h.label)}</h3>${h.rel ? `<span class="rel">${h.rel}</span>` : ''}</div>`;
      lastDay = k;
    }
    html += eventCard(ev, false, h.today);
  }
  return html;
}

function eventCard(ev, showTown, today) {
  const by = ev.mine ? '<b>you</b>' : `<b>${esc(ev.author.displayName)}</b> @${esc(ev.author.handle)}`;
  const also = ev.alsoFrom?.length ? ` · also ${ev.alsoFrom.map(a => '@' + esc(a.handle)).join(', ')}` : '';
  const when = ev.allDay ? 'All day' : fmtTime(ev.startsAt, ev.townTz);
  const until = !ev.allDay && ev.endsAt ? `<small>to ${fmtTime(ev.endsAt, ev.townTz)}</small>` : '';
  const tags = [
    ev.visibility === 'private' ? '<span class="tag">Only me</span>' : '',
    ev.hidden ? '<span class="tag warn">Hidden after reports</span>' : '',
    ev.sourceId ? `<span class="tag" title="Imported">via ${esc(ev.sourceLabel || 'source')}</span>` : '',
  ].join('');
  return `<article class="event${today ? ' today' : ''}${ev.hidden ? ' hidden-ev' : ''}" data-id="${esc(ev.id)}" data-act="open" tabindex="0" role="button" aria-label="${esc(ev.title)}, details">
    <div class="when">${when}${until}</div>
    <div>
      <h4 class="title">${esc(ev.title)}</h4>
      <div class="meta">${ev.location ? `<span>📍 ${esc(ev.location)}</span>` : ''}${showTown ? `<span>${esc(ev.townName)}</span>` : ''}${tags}</div>
      ${ev.description ? `<div class="desc">${esc(ev.description)}</div>` : ''}
    </div>
    <div class="foot">
      <span class="who">Added by ${by}${also}</span>
      <span>${ev.mine
        ? `${ev.sourceId ? '' : '<button class="linkish" data-act="edit">Edit</button>'}<button class="linkish danger" data-act="delete">Delete</button>`
        : `<button class="linkish" data-act="report">Report</button>`}</span>
    </div>
  </article>`;
}

async function onFeedClick(e) {
  const more = e.target.closest('.town-more');
  if (more) {
    state.townFilter = more.dataset.town; store.set('lastTown', state.townFilter);
    return renderFeed().then(() => window.scrollTo({ top: 0 }));
  }
  const btn = e.target.closest('[data-act]'); if (!btn) return;
  const card = btn.closest('.event'); const ev = state.events.find(x => x.id === card.dataset.id); if (!ev) return;
  eventAction(btn.dataset.act, ev);
}

async function eventAction(act, ev) {
  if (act === 'open') return openDetail(ev);
  if (act === 'edit') return openEventForm(ev);
  if (act === 'report') {
    state.reporting = ev; $('reportForm').reset();
    $('reportWhat').textContent = `"${ev.title}" added by @${ev.author.handle}`;
    return $('dlgReport').showModal();
  }
  if (act === 'delete') {
    const msg = ev.sourceId ? 'Delete this imported event? It may come back the next time its source refreshes. To stop it for good, remove the source.' : `Delete "${ev.title}"?`;
    if (!confirm(msg)) return;
    try { await api.del('/events/' + ev.id); toast('Deleted'); loadFeed(); } catch (err) { toast(errMsg(err)); }
  }
}

// ── Detail modal ──────────────────────────────────────────────────
function fmtWhen(ev) {
  const tz = ev.townTz || undefined;
  const opt = (o) => { try { return { ...o, timeZone: tz }; } catch { return o; } };
  const day = t => new Date(t).toLocaleDateString([], opt({ weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }));
  if (ev.allDay) {
    const lastDay = ev.endsAt ? ev.endsAt - 1 : ev.startsAt;
    return dayKey(lastDay, ev.townTz) !== dayKey(ev.startsAt, ev.townTz) ? `${day(ev.startsAt)} to ${day(lastDay)}, all day` : `${day(ev.startsAt)}, all day`;
  }
  const end = ev.endsAt ? (dayKey(ev.endsAt, ev.townTz) === dayKey(ev.startsAt, ev.townTz) ? ` to ${fmtTime(ev.endsAt, ev.townTz)}` : ` to ${day(ev.endsAt)}, ${fmtTime(ev.endsAt, ev.townTz)}`) : '';
  return `${day(ev.startsAt)}<br>${fmtTime(ev.startsAt, ev.townTz)}${end}`;
}

function openDetail(ev) {
  const d = $('dlgDetail');
  const by = ev.mine ? 'you' : `${esc(ev.author.displayName)} (@${esc(ev.author.handle)})`;
  const also = ev.alsoFrom?.length ? `<div class="muted">Also added by ${ev.alsoFrom.map(a => '@' + esc(a.handle)).join(', ')}</div>` : '';
  const map = ev.location ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(ev.location + ', ' + ev.townName)}` : '';
  let host = ''; try { host = ev.url ? new URL(ev.url).hostname.replace(/^www\./, '') : ''; } catch {}
  $('detailBody').innerHTML = `
    <div class="detail-head">
      <h2>${esc(ev.title)}</h2>
      <button class="icon-btn" style="color:var(--ink)" type="button" data-close aria-label="Close">✕</button>
    </div>
    <dl class="detail-list">
      <dt>When</dt><dd>${fmtWhen(ev)}</dd>
      <dt>Town</dt><dd>${esc(ev.townName)}</dd>
      ${ev.location ? `<dt>Where</dt><dd>${esc(ev.location)} <a class="map-link" href="${esc(map)}" target="_blank" rel="noopener noreferrer">Map</a></dd>` : ''}
      <dt>Added by</dt><dd>${by}${also}</dd>
      ${ev.sourceId ? `<dt>Source</dt><dd>${esc(ev.sourceLabel || 'Imported')}${host ? ` <span class="muted">· ${esc(host)}</span>` : ''}</dd>` : ''}
    </dl>
    <div class="tags">${ev.visibility === 'private' ? '<span class="tag">Only me</span>' : ''}${ev.hidden ? '<span class="tag warn">Hidden after reports</span>' : ''}</div>
    ${ev.description ? `<div class="detail-desc">${esc(ev.description)}</div>` : ''}
    <div class="actions detail-actions">
      ${ev.mine
        ? `${ev.sourceId ? '' : '<button class="btn ghost small" type="button" data-act="edit">Edit</button>'}<button class="btn ghost small" type="button" data-act="delete">Delete</button>`
        : '<button class="btn ghost small" type="button" data-act="report">Report</button>'}
      <span class="spacer"></span>
      ${ev.url ? `<a class="btn primary" href="${esc(ev.url)}" target="_blank" rel="noopener noreferrer">Open from source ↗</a>` : ''}
    </div>`;
  $('detailBody').querySelector('[data-close]').onclick = () => d.close();
  $('detailBody').querySelectorAll('[data-act]').forEach(b => b.onclick = () => { d.close(); eventAction(b.dataset.act, ev); });
  d.showModal();
}

// ── Add / edit ────────────────────────────────────────────────────
function pad(n) { return String(n).padStart(2, '0'); }
function toDateInput(t, tz) { const p = parts(t, tz); return `${p.y}-${pad(p.m)}-${pad(p.d)}`; }
function toTimeInput(t, tz) { const p = parts(t, tz); return `${pad(p.h)}:${pad(p.mi)}`; }
const townTzOf = id => state.towns.find(t => t.id === id)?.timezone || null;

function openEventForm(ev = null) {
  if (!state.towns.length) return go('towns');
  state.editing = ev;
  const f = $('eventForm');
  f.reset(); $('eventError').hidden = true;
  f.townId.innerHTML = state.towns.map(t => `<option value="${esc(t.id)}">${esc(t.label)}</option>`).join('');
  f.townId.disabled = !!ev;
  $('eventFormTitle').textContent = ev ? 'Edit happening' : 'Add a happening';
  if (ev) {
    f.townId.value = ev.townId; f.title.value = ev.title; f.location.value = ev.location || '';
    f.url.value = ev.url || ''; f.description.value = ev.description || '';
    f.date.value = toDateInput(ev.startsAt, ev.townTz);
    f.allDay.checked = ev.allDay;
    if (!ev.allDay) { f.start.value = toTimeInput(ev.startsAt, ev.townTz); if (ev.endsAt) f.end.value = toTimeInput(ev.endsAt, ev.townTz); }
    f.private.checked = ev.visibility === 'private';
  } else {
    f.townId.value = state.townFilter || state.towns[0].id;
    f.date.value = toDateInput(Date.now(), townTzOf(f.townId.value));
  }
  f.start.disabled = f.end.disabled = f.allDay.checked;
  $('dlgEvent').showModal();
}

async function saveEvent(e) {
  e.preventDefault();
  const f = e.target, err = $('eventError');
  err.hidden = true;
  const allDay = f.allDay.checked || !f.start.value;
  const [y, m, d] = f.date.value.split('-').map(Number);
  const tz = state.editing ? state.editing.townTz : townTzOf(f.townId.value);
  const at = hhmm => { const [h, mi] = hhmm.split(':').map(Number); return zoned(y, m, d, h, mi, tz); };
  const startsAt = allDay ? zoned(y, m, d, 0, 0, tz) : at(f.start.value);
  let endsAt = !allDay && f.end.value ? at(f.end.value) : null;
  if (endsAt && endsAt <= startsAt) endsAt += 86400e3;   // ends after midnight
  const body = {
    title: f.title.value, location: f.location.value, url: f.url.value, description: f.description.value,
    startsAt, endsAt, allDay, visibility: f.private.checked ? 'private' : 'public',
  };
  await withBusy($('eventSave'), async () => {
    try {
      if (state.editing) await api.patch('/events/' + state.editing.id, body);
      else await api.post('/events', { ...body, townId: f.townId.value });
      $('dlgEvent').close();
      toast(state.editing ? 'Saved' : 'Added');
      if (state.view === 'feed') loadFeed(); else go('feed');
    } catch (x) { err.textContent = errMsg(x); err.hidden = false; }
  });
}

async function sendReport(e) {
  e.preventDefault();
  const f = e.target, ev = state.reporting;
  try {
    await api.post(`/events/${ev.id}/report`, { reason: f.reason.value, note: f.note.value });
    $('dlgReport').close(); toast('Thanks. We\'ll take a look.');
  } catch (x) { toast(errMsg(x)); }
}

// ══════════════════════════════════════════════════════════════════
// My towns
// ══════════════════════════════════════════════════════════════════

async function renderTowns() {
  main().innerHTML = `
    <section class="panel">
      <h2>Add a town</h2>
      <form id="townForm" autocomplete="off">
        <div class="row">
          <label>Town <input name="name" required maxlength="80" placeholder="Springfield"></label>
          <label class="time">State <input name="region" required maxlength="40" placeholder="IL" style="text-transform:uppercase"></label>
        </div>
        <div class="suggest" id="townSuggest" hidden></div>
        <button class="btn primary" type="submit">Add town</button>
      </form>
    </section>
    <div class="section-head"><h2>My towns</h2></div>
    <section class="panel"><ul class="list" id="townList"><li class="muted">Loading…</li></ul></section>`;

  const f = $('townForm');
  let timer;
  const suggest = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = f.name.value.trim() + (f.region.value.trim() ? ', ' + f.region.value.trim() : '');
      const box = $('townSuggest');
      if (!box) return;
      if (f.name.value.trim().length < 2) { box.hidden = true; return; }
      try {
        const { towns } = await api.get('/towns/search?q=' + encodeURIComponent(q));
        const fresh = towns.filter(t => !state.towns.some(m => m.id === t.id));
        if (!box.isConnected) return;
        box.innerHTML = fresh.map(t => `<button type="button" data-id="${esc(t.id)}">${esc(t.label)} <span class="muted">· ${t.members} ${t.members === 1 ? 'person' : 'people'}</span></button>`).join('');
        box.hidden = !fresh.length;
      } catch { box.hidden = true; }
    }, 250);
  };
  f.name.addEventListener('input', suggest); f.region.addEventListener('input', suggest);
  $('townSuggest').addEventListener('click', async e => {
    const b = e.target.closest('[data-id]'); if (!b) return;
    try { await api.post('/me/towns', { townId: b.dataset.id }); toast('Town added'); renderTowns(); } catch (x) { toast(errMsg(x)); }
  });
  f.addEventListener('submit', async e => {
    e.preventDefault();
    await withBusy(f.querySelector('[type=submit]'), async () => {
      try {
        const { town } = await api.post('/me/towns', { name: f.name.value, region: f.region.value, timezone: browserTz() });
        toast(`${town.label} added`); renderTowns();
      } catch (x) { toast(errMsg(x)); }
    });
  });

  try { await loadTowns(); } catch (e) { $('townList').innerHTML = `<li class="form-error">${esc(errMsg(e))}</li>`; return; }
  $('townList').innerHTML = state.towns.length ? state.towns.map(t => `
    <li data-id="${esc(t.id)}"><div class="main"><b>${esc(t.label)}</b><div class="sub">${t.kind === 'region' ? 'Region catch-all: events from regional sources that name none of the towns · ' : ''}${esc(t.timezone || '')}</div></div>
      <span><button class="btn small" data-act="view">See happenings</button> <button class="linkish danger" data-act="remove">Remove</button></span></li>`).join('')
    : '<li class="muted">No towns yet. Add the place you live, and anywhere else you like to keep tabs on.</li>';
  $('townList').onclick = async e => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const id = b.closest('li').dataset.id;
    if (b.dataset.act === 'view') { state.townFilter = id; store.set('lastTown', id); return go('feed'); }
    if (!confirm('Remove this town from your list? Your own happenings there stay, but you won\'t see the town in your feed.')) return;
    try { await api.del('/me/towns/' + id); renderTowns(); } catch (x) { toast(errMsg(x)); }
  };
}

// ══════════════════════════════════════════════════════════════════
// People
// ══════════════════════════════════════════════════════════════════

function personRow(u) {
  const btn = u.isMe ? '<span class="muted">You</span>'
    : `<button class="btn small ${u.isFollowing ? '' : 'primary'}" data-act="${u.isFollowing ? 'unfollow' : 'follow'}">${u.isFollowing ? 'Following' : 'Follow'}</button>`;
  return `<li data-handle="${esc(u.handle)}"><div class="person"><span class="avatar" aria-hidden="true">${esc(initials(u))}</span>
    <div class="main"><b>${esc(u.displayName)}</b><div class="sub">@${esc(u.handle)}</div></div></div>${btn}</li>`;
}

async function renderPeople() {
  main().innerHTML = `
    <section class="panel">
      <h2>Find people</h2>
      <label>Search by handle or name <input id="peopleQ" type="search" autocomplete="off" placeholder="@handle or name"></label>
      <ul class="list" id="peopleResults"></ul>
      <p class="muted" style="margin:8px 0 0">When you follow someone, the happenings they add show up in your list for any town you've also added.</p>
    </section>
    <div class="tabs" role="tablist">
      <button role="tab" aria-selected="true" data-tab="following">Following</button>
      <button role="tab" aria-selected="false" data-tab="followers">Followers</button>
    </div>
    <section class="panel"><ul class="list" id="peopleList"><li class="muted">Loading…</li></ul></section>`;

  let timer;
  $('peopleQ').addEventListener('input', e => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = e.target.value.trim();
      if (q.replace(/^@/, '').length < 2) { $('peopleResults').innerHTML = ''; return; }
      try {
        const { users } = await api.get('/users/search?q=' + encodeURIComponent(q));
        $('peopleResults').innerHTML = users.length ? users.map(personRow).join('') : '<li class="muted">No one by that name yet.</li>';
      } catch (x) { $('peopleResults').innerHTML = `<li class="form-error">${esc(errMsg(x))}</li>`; }
    }, 250);
  });

  let tab = 'following';
  const loadList = async () => {
    try {
      const { users } = await api.get('/me/' + tab);
      const following = tab === 'following' ? new Set(users.map(u => u.id)) : new Set((await api.get('/me/following')).users.map(u => u.id));
      $('peopleList').innerHTML = users.length ? users.map(u => personRow({ ...u, isFollowing: following.has(u.id) })).join('')
        : `<li class="muted">${tab === 'following' ? "You're not following anyone yet. Search above." : 'No followers yet.'}</li>`;
    } catch (x) { $('peopleList').innerHTML = `<li class="form-error">${esc(errMsg(x))}</li>`; }
  };
  document.querySelector('.tabs').onclick = e => {
    const b = e.target.closest('[data-tab]'); if (!b) return;
    tab = b.dataset.tab;
    document.querySelectorAll('.tabs [data-tab]').forEach(x => x.setAttribute('aria-selected', String(x === b)));
    loadList();
  };
  const onClick = async e => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const handle = b.closest('li').dataset.handle;
    try {
      if (b.dataset.act === 'follow') await api.post(`/users/${encodeURIComponent(handle)}/follow`);
      else await api.del(`/users/${encodeURIComponent(handle)}/follow`);
      const now = b.dataset.act === 'follow';
      b.dataset.act = now ? 'unfollow' : 'follow'; b.textContent = now ? 'Following' : 'Follow'; b.classList.toggle('primary', !now);
      toast(now ? `Following @${handle}` : `Unfollowed @${handle}`);
    } catch (x) { toast(errMsg(x)); }
  };
  $('peopleResults').onclick = onClick; $('peopleList').onclick = onClick;
  loadList();
}

// ══════════════════════════════════════════════════════════════════
// Sources
// ══════════════════════════════════════════════════════════════════

function checkResultHtml(r, ok, tz) {
  const day = t => { const p = parts(t, tz); return new Date(Date.UTC(p.y, p.m - 1, p.d, 12)).toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' }); };
  const sample = (r.sample || []).map(s => `<li>${esc(day(s.startsAt))}${s.allDay ? '' : ' ' + esc(fmtTime(s.startsAt, tz))} · ${esc(s.title)}</li>`).join('');
  return `<div class="check-result ${ok ? 'ok' : 'bad'}"><b>${ok ? '✓ Works.' : '✗ Not added.'}</b> ${esc(r.message)}
    ${r.url && r.discoveredFrom ? `<div class="muted" style="font-size:14px">Using ${esc(r.url)}</div>` : ''}
    ${r.towns?.length ? `<div class="muted" style="font-size:14px">Places that name none of the towns stay in the region. Use <b>Places</b> under My sources to send a venue (like a branch library) to its town.</div>` : ''}
    ${sample ? `<ul>${sample}</ul>` : ''}
    ${!ok && r.aiAvailable ? `<p style="margin:8px 0 0">The page loaded, but no calendar format was found. <button class="btn small" type="button" data-ai="test">Try reading it with AI</button></p>` : ''}
    ${ok && r.kind === 'ai' && !r.saved ? `<p style="margin:8px 0 0"><button class="btn primary small" type="button" data-ai="add">Looks right: add these events</button></p>` : ''}</div>`;
}

async function renderSources() {
  main().innerHTML = `
    <section class="panel">
      <h2>Add a source</h2>
      <p class="muted" style="margin-top:-6px">Paste a town calendar's iCal (.ics), RSS feed, or events page. We test it right away and only keep it if real upcoming events come out. Imported events show up for you and the people who follow you.</p>
      <form id="sourceForm">
        <label>Town <select name="townId" required></select></label>
        <div id="newRegion" hidden>
          <p class="muted" style="margin:0 0 6px">A region is for sites that cover several towns, like a county library system. Each event goes to the town its location names (any town in that state on Hometown Happenings). The rest stay in the region. When someone adds a matching town later, its events move there.</p>
          <div class="row">
            <label>Region name <input name="regionName" maxlength="80" placeholder="Cherokee County area"></label>
            <label class="time">State <input name="regionState" maxlength="40" placeholder="GA" style="text-transform:uppercase"></label>
          </div>
        </div>
        <label>Address <input name="url" type="url" required placeholder="https://www.yourtown.gov/calendar.ics"></label>
        <label>Name <input name="label" maxlength="100" placeholder="Optional, e.g. Village calendar"></label>
        <div class="actions" style="justify-content:flex-start">
          <button class="btn primary" type="submit" id="srcAdd">Check &amp; add</button>
          <button class="btn ghost" type="button" id="srcTest">Just test it</button>
        </div>
        <div id="srcResult"></div>
      </form>
    </section>
    <div class="section-head"><h2>My sources</h2></div>
    <section class="panel"><ul class="list" id="sourceList"><li class="muted">Loading…</li></ul></section>`;

  try { await loadTowns(); } catch (e) { toast(errMsg(e)); }
  const f = $('sourceForm');
  if (!state.towns.length) {
    f.innerHTML = `<p>Add a town first. <button class="btn small" type="button" onclick="go('towns')">Add a town</button></p>`;
  } else {
    const fillTowns = () => {
      f.townId.innerHTML = state.towns.map(t => `<option value="${esc(t.id)}">${esc(t.label)}</option>`).join('')
        + '<option value="__region">＋ New region (covers several towns)…</option>';
    };
    fillTowns();
    if (state.townFilter) f.townId.value = state.townFilter;
    const isNewRegion = () => f.townId.value === '__region';
    const syncRegion = () => {
      $('newRegion').hidden = !isNewRegion();
      f.regionName.required = f.regionState.required = isNewRegion();
      if (isNewRegion() && !f.regionState.value) f.regionState.value = state.towns.find(t => t.kind !== 'region')?.region || '';
    };
    f.townId.addEventListener('change', syncRegion); syncRegion();
    const run = async (add, btn, ai = false) => {
      if (!f.reportValidity()) return;
      $('srcResult').innerHTML = `<p class="muted">${ai ? 'Reading the page with AI… this can take up to a minute.' : 'Checking the source… this can take a few seconds.'}</p>`;
      await withBusy(btn, async () => {
        try {
          if (isNewRegion()) {
            const { town } = await api.post('/me/towns', { name: f.regionName.value, region: f.regionState.value, kind: 'region', timezone: browserTz() });
            await loadTowns(); fillTowns(); f.townId.value = town.id; syncRegion();
            f.regionName.value = '';
          }
          if (add) {
            const r = await api.post('/sources', { townId: f.townId.value, url: f.url.value, label: f.label.value, ai });
            $('srcResult').innerHTML = checkResultHtml({ ...r.result, saved: true }, true, townTzOf(f.townId.value));
            toast(`Added. ${r.result.count} events imported.`);
            f.url.value = ''; f.label.value = '';
            loadSources();
          } else {
            const r = await api.post('/sources/check', { townId: f.townId.value, url: f.url.value, ai });
            $('srcResult').innerHTML = checkResultHtml(r.result, r.result.ok, townTzOf(f.townId.value));
          }
        } catch (x) {
          $('srcResult').innerHTML = x.body?.result ? checkResultHtml(x.body.result, false, townTzOf(f.townId.value)) : `<div class="check-result bad">${esc(errMsg(x))}</div>`;
        }
      });
    };
    f.addEventListener('submit', e => { e.preventDefault(); run(true, $('srcAdd')); });
    $('srcTest').addEventListener('click', () => run(false, $('srcTest')));
    // AI reading: preview first ("test"), then the person confirms ("add").
    $('srcResult').addEventListener('click', e => {
      const b = e.target.closest('[data-ai]'); if (!b) return;
      run(b.dataset.ai === 'add', b, true);
    });
  }
  loadSources();
}

async function loadSources() {
  const el = $('sourceList');
  try {
    const { sources } = await api.get('/me/sources');
    // Grouped under a heading per town or region, towns A–Z, regions after them.
    const key = s => `${s.regional ? 1 : 0}|${(s.townName || '').toLowerCase()}|${s.townId}`;
    sources.sort((a, b) => key(a).localeCompare(key(b)) || (a.label || '').localeCompare(b.label || ''));
    let lastTown = null;
    el.innerHTML = sources.length ? sources.map(s => {
      const head = s.townId !== lastTown
        ? `<li class="group-head"><h3>${esc(s.townName)}${s.regional ? ' <span class="tag">Region</span>' : ''}</h3></li>` : '';
      lastTown = s.townId;
      const status = s.status === 'ok' ? `<span class="tag ok">${s.lastCount} upcoming</span>`
        : s.status === 'paused' ? '<span class="tag warn">Paused after repeated failures</span>'
        : `<span class="tag warn">Failing</span>`;
      const checked = s.lastCheckedAt ? `checked ${new Date(s.lastCheckedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : '';
      return head + `<li data-id="${esc(s.id)}"><div class="main"><b>${esc(s.label)}</b> ${status}
          <div class="sub">${esc({ ical: 'iCal', rss: 'RSS', json: 'Calendar data', html: 'Web page', ai: 'AI reading', sitemap: 'Sitemap' }[s.kind] || s.kind)} · ${esc(checked)}</div>
          <div class="sub">${esc(s.url)}</div>
          ${s.lastError && s.status !== 'ok' ? `<div class="sub" style="color:var(--accent)">${esc(s.lastError)}</div>` : ''}
          ${s.detailsBlocked ? `<div class="sub">This site doesn't allow automated access to its event pages, so its events show title, time and link only.</div>` : ''}</div>
        <span>${s.regional ? '<button class="btn small ghost" data-act="places">Places</button> ' : ''}<button class="btn small" data-act="refresh">Refresh</button> <button class="linkish danger" data-act="delete">Remove</button></span></li>`;
    }).join('') : '<li class="muted">No sources yet.</li>';
  } catch (x) { el.innerHTML = `<li class="form-error">${esc(errMsg(x))}</li>`; return; }
  el.onclick = async e => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const id = b.closest('li').dataset.id;
    if (b.dataset.act === 'places') return togglePlaces(b.closest('li'), id);
    if (b.dataset.act === 'delete') {
      if (!confirm('Remove this source? Events imported from it are removed too.')) return;
      try { await api.del('/sources/' + id); toast('Source removed'); loadSources(); } catch (x) { toast(errMsg(x)); }
    } else {
      await withBusy(b, async () => {
        try {
          const { result } = await api.post(`/sources/${id}/refresh`);
          loadSources().then(() => {
            const row = $('sourceList').querySelector(`li[data-id="${CSS.escape(id)}"] .main`);
            if (row) row.insertAdjacentHTML('beforeend', `<div class="check-result ${result.ok ? 'ok' : 'bad'}" style="font-size:14px">${esc(result.ok ? 'Refreshed. ' : '')}${esc(result.message)}</div>`);
          });
          toast(result.ok ? `Refreshed: ${result.count} upcoming` : 'Refresh failed');
        }
        catch (x) { toast(errMsg(x)); }
      });
    }
  };
}

// A regional source's venues and the town each one goes to.
async function togglePlaces(li, id) {
  const open = li.nextElementSibling?.classList.contains('places-row');
  if (open) { li.nextElementSibling.remove(); return; }
  const row = document.createElement('li');
  row.className = 'places-row';
  row.innerHTML = '<p class="muted">Loading places…</p>';
  li.after(row);
  const draw = d => {
    const opts = sel => `<option value="">${esc(d.region.name)} (catch-all)</option>` +
      d.towns.map(t => `<option value="${esc(t.id)}"${t.id === sel ? ' selected' : ''}>${esc(t.name)}</option>`).join('');
    row.innerHTML = `<div class="main">
      <p class="muted" style="margin:0 0 8px">Upcoming events by venue. Matched by town name automatically; pick a town to send a venue's events there. Only towns in ${esc(d.region.region)} that someone has added are listed.</p>
      <table class="places">${d.places.map(p => `<tr data-place="${esc(p.place)}"><td>${esc(p.place || '(no location)')} <span class="muted">· ${p.count}</span></td>
        <td>${p.place ? `<select>${opts(p.townId)}</select>${p.how === 'name' ? ' <span class="muted" title="The location names this town">auto</span>' : ''}` : ''}</td></tr>`).join('')
        || '<tr><td class="muted">No upcoming events.</td></tr>'}</table></div>`;
  };
  try { draw(await api.get(`/sources/${id}/places`)); }
  catch (x) { row.innerHTML = `<p class="form-error">${esc(errMsg(x))}</p>`; return; }
  row.onchange = async e => {
    const tr = e.target.closest('tr[data-place]'); if (!tr) return;
    e.target.disabled = true;
    try { draw(await api.put(`/sources/${id}/places`, { place: tr.dataset.place, townId: e.target.value || null })); toast('Saved'); }
    catch (x) { toast(errMsg(x)); e.target.disabled = false; }
  };
}

// ══════════════════════════════════════════════════════════════════
// Look: colourway and light/dark (this browser only)
// ══════════════════════════════════════════════════════════════════

// [key, name, tagline] — keys match [data-scheme] blocks in styles.css.
const SCHEMES = [
  ['summer',   'Summer',         'Forest, Cream & Tomato'],
  ['autumn',   'Autumn',         'Maple, Oat & Harvest Gold'],
  ['polestar', 'Polestar',       'Void, Snow & Swedish Gold'],
  ['ferrari',  'Ferrari',        'Rosso Corsa & Giallo Modena'],
  ['porsche',  'Porsche GT3 RS', 'Graphite, GT Silver & Python Green'],
  ['bmw',      'BMW M',          'M navy & M Blue, with the stripe'],
  ['amg',      'Mercedes-AMG',   'Obsidian, Silver Arrows & teal'],
  ['mclaren',  'McLaren',        'Anthracite & Papaya'],
  ['audi',     'Audi RS',        'Nardo Grey & RS Red'],
  ['volvo',    'Volvo Rally',    'Polestar Cyan & Swedish Yellow'],
];
const LOOK_KEYS = { scheme: 'hh_scheme', mode: 'hh_mode' };
const look = {
  scheme() { const k = localStorage.getItem(LOOK_KEYS.scheme); return SCHEMES.some(s => s[0] === k) ? k : 'summer'; },
  mode()   { const m = localStorage.getItem(LOOK_KEYS.mode); return m === 'light' || m === 'dark' ? m : 'auto'; },
};
function applyLook() {
  const root = document.documentElement, mode = look.mode();
  root.dataset.scheme = look.scheme();
  if (mode === 'auto') delete root.dataset.mode; else root.dataset.mode = mode;
  // Browser chrome (mobile address bar) matches the band.
  const band = getComputedStyle(document.querySelector('header.band')).backgroundColor;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', band);
}

// ══════════════════════════════════════════════════════════════════
// Settings
// ══════════════════════════════════════════════════════════════════

function openSettings(tab = 'account') {
  const d = $('dlgSettings'), body = $('settingsBody');
  const u = state.user || {};
  const token = store.get('account');
  const tabs = [['account', 'Account'], ['look', 'Look'], ['server', 'Server'], ...(u.isAdmin ? [['reports', 'Reports']] : [])];
  body.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center"><h2 style="margin:0">Settings</h2>
      <button class="icon-btn" style="color:var(--ink)" type="button" data-close aria-label="Close">✕</button></div>
    <div class="tabs">${tabs.map(([k, l]) => `<button type="button" data-tab="${k}" aria-selected="${k === tab}">${l}</button>`).join('')}</div>
    <div id="settingsPane"></div>`;
  body.querySelector('[data-close]').onclick = () => d.close();
  body.querySelector('.tabs').onclick = e => { const b = e.target.closest('[data-tab]'); if (b) openSettings(b.dataset.tab); };
  const pane = $('settingsPane');

  if (tab === 'account') {
    pane.innerHTML = `
      <p><b>@${esc(u.handle)}</b></p>
      <form id="nameForm" class="inline-form"><label>Display name <input name="displayName" maxlength="50" value="${esc(u.displayName)}"></label><button class="btn" type="submit">Save</button></form>
      ${token ? `<h3 style="margin-top:20px">Account token</h3>
        <p class="muted" style="margin-top:4px">This is how you sign in on another device. Keep it somewhere safe and don't share it. We only store a fingerprint of it, so it can't be recovered if you lose it.</p>
        <div class="token-box">${esc(token)}</div>
        <div class="actions" style="justify-content:flex-start"><button class="btn small" type="button" id="copyToken">Copy token</button></div>`
        : '<p class="muted">Signed in with Google.</p>'}
      <h3 style="margin-top:20px">Sign out</h3>
      <div class="actions" style="justify-content:flex-start">
        <button class="btn" type="button" id="signOut">Sign out</button>
        <button class="btn" type="button" id="signOutAll">Sign out everywhere</button>
      </div>
      <h3 style="margin-top:20px">Delete account</h3>
      <p class="muted" style="margin-top:4px">Removes your account, your happenings, sources and follows.</p>
      <button class="btn danger small" type="button" id="deleteAcct">Delete my account</button>
      <p class="muted" style="font-size:13px;margin-top:20px">Hometown Happenings ${APP_VERSION}</p>`;
    $('nameForm').onsubmit = async e => {
      e.preventDefault();
      try { await api.patch('/me', { displayName: e.target.displayName.value }); state.user.displayName = e.target.displayName.value; store.set('user', JSON.stringify(state.user)); toast('Saved'); }
      catch (x) { toast(errMsg(x)); }
    };
    if (token) $('copyToken').onclick = () => navigator.clipboard.writeText(token).then(() => toast('Copied'), () => toast('Select the token and copy it'));
    const out = async all => {
      if (token && !confirm('Make sure you saved your account token first. Without it you can\'t sign back in.')) return;
      try { await api.post(all ? '/auth/signout-all' : '/auth/signout'); } catch {}
      api.clearSession(); state.user = null; d.close(); render();
    };
    $('signOut').onclick = () => out(false);
    $('signOutAll').onclick = () => out(true);
    $('deleteAcct').onclick = async () => {
      if (prompt(`Type your handle (${u.handle}) to delete your account for good.`) !== u.handle) return;
      try { await api.del('/me'); api.clearSession(); state.user = null; d.close(); render(); toast('Account deleted'); } catch (x) { toast(errMsg(x)); }
    };
  }

  if (tab === 'look') {
    const cur = look.scheme(), mode = look.mode();
    pane.innerHTML = `
      <h3>Colourway</h3>
      <div class="schemes">${SCHEMES.map(([k, n, t]) => `
        <button type="button" class="scheme-card" data-scheme="${k}" aria-pressed="${k === cur}">
          <span class="scheme-chips" aria-hidden="true"><span></span><span></span><span></span></span>
          <span class="scheme-name">${n}</span><span class="scheme-tag">${t}</span>
        </button>`).join('')}</div>
      <div class="look-row">
        <div><b>Light or dark</b><div class="muted" style="font-size:14px">Auto follows this device.</div></div>
        <div class="seg" role="group" aria-label="Light or dark">${[['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']].map(([k, l]) =>
          `<button type="button" data-mode="${k}" aria-pressed="${k === mode}">${l}</button>`).join('')}</div>
      </div>
      <p class="muted" style="font-size:14px">Saved in this browser only.</p>`;
    pane.onclick = e => {
      const c = e.target.closest('.scheme-card'), m = e.target.closest('.seg [data-mode]');
      if (c) { localStorage.setItem(LOOK_KEYS.scheme, c.dataset.scheme); applyLook(); pane.querySelectorAll('.scheme-card').forEach(x => x.setAttribute('aria-pressed', String(x === c))); }
      if (m) { localStorage.setItem(LOOK_KEYS.mode, m.dataset.mode); applyLook(); pane.querySelectorAll('.seg [data-mode]').forEach(x => x.setAttribute('aria-pressed', String(x === m))); }
    };
  }

  if (tab === 'server') {
    pane.innerHTML = `
      <form id="srvForm"><label>Worker URL <input name="url" type="url" required value="${esc(api.base())}"></label>
      <p class="muted" style="margin-top:-4px">Stored only in this browser. Changing it signs you out here.</p>
      <button class="btn" type="submit">Save</button></form>`;
    $('srvForm').onsubmit = e => {
      e.preventDefault();
      const url = e.target.url.value.trim().replace(/\/+$/, '');
      if (url === api.base()) return d.close();
      api.clearSession(); store.set('worker', url); state.user = null; d.close(); render();
    };
  }

  if (tab === 'reports') {
    pane.innerHTML = '<p class="muted">Loading…</p>';
    api.get('/admin/reports').then(({ reports }) => {
      if (!reports.length) { pane.innerHTML = '<p class="muted">No open reports.</p>'; return; }
      const byEvent = new Map();
      for (const r of reports) { if (!byEvent.has(r.event_id)) byEvent.set(r.event_id, { ...r, reasons: [] }); byEvent.get(r.event_id).reasons.push(`${r.reason} (@${r.reporter})${r.note ? ': ' + r.note : ''}`); }
      pane.innerHTML = `<ul class="list">${[...byEvent.values()].map(r => `
        <li data-id="${esc(r.event_id)}"><div class="main"><b>${esc(r.title)}</b> ${r.hidden ? '<span class="tag warn">Hidden</span>' : ''}
          <div class="sub">by @${esc(r.author)} · ${r.total} report${r.total === 1 ? '' : 's'}</div>
          <div class="sub">${r.reasons.map(esc).join('<br>')}</div></div>
          <span><button class="linkish" data-act="dismiss">Dismiss</button><button class="linkish" data-act="hide">Hide</button><button class="linkish danger" data-act="delete">Delete</button></span></li>`).join('')}</ul>`;
      pane.onclick = async e => {
        const b = e.target.closest('[data-act]'); if (!b) return;
        try { await api.post('/admin/events/' + b.closest('li').dataset.id, { action: b.dataset.act }); openSettings('reports'); } catch (x) { toast(errMsg(x)); }
      };
    }).catch(x => { pane.innerHTML = `<p class="form-error">${esc(errMsg(x))}</p>`; });
  }

  if (!d.open) d.showModal();
}

// Keep the feed current while the page is open: drop ended events every
// minute, and reload from the Worker every 15 minutes or when the tab comes back.
setInterval(() => {
  if (state.view === 'feed' && document.visibilityState === 'visible' && state.events.some(ev => effectiveEnd(ev) < Date.now())) renderFeedList();
}, 60e3);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.view === 'feed' && api.signedIn() && $('feed') &&
      Date.now() - (state.feedLoadedAt || 0) > 15 * 60e3) loadFeed();
});
setInterval(() => { if (state.view === 'feed' && document.visibilityState === 'visible' && api.signedIn() && $('feed')) loadFeed(); }, 15 * 60e3);

window.go = go;
boot();
