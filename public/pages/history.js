/**
 * HISTORY page — which PC, at what time, as which user, on which application,
 * did what.
 *
 * A PC is never bound to an employee: the actor is whoever is signed in to the
 * portal on that machine. This page groups the recorded activity the way it
 * actually happened:
 *
 *   PC → signed-in session (one portal account, one continuous period)
 *        → the things that account did, each with its timestamp.
 *
 * Vanilla ES module. All network I/O goes through the api client; this module
 * never calls `fetch` itself.
 */
import {
  el,
  badge,
  input,
  select,
  emptyState,
  errorState,
  skeleton,
  toast,
} from '../primitives.js';
import { api } from '../data/client.js';

const PORTAL_LABELS = { rtelogs: 'Rtelogs', zms: 'ZMS' };
const KIND_TEXT = {
  identity: 'signed in / heartbeat',
  marks: 'saved Location Review marks',
  handoff: 'handed off the Rtelogs sign-in for the driver index',
  alert: 'Trucks Guard alert',
};

/* --------------------------------------------------------------- formatting */

function fmtTime(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function fmtClock(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

function fmtDuration(startIso, endIso) {
  const ms = Date.parse(endIso) - Date.parse(startIso);
  if (!Number.isFinite(ms) || ms < 0) return '';
  const mins = Math.round(ms / 60000);
  if (mins < 1) return '<1 min';
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

function rel(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

/** "Dec 14 · 12:30 PM – 2:05 PM" across midnight-safe bounds. */
function fmtRange(startIso, endIso) {
  const s = new Date(startIso);
  const e = new Date(endIso);
  const sameDay = s.toDateString() === e.toDateString();
  const day = s.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return sameDay
    ? `${day} · ${fmtClock(startIso)} – ${fmtClock(endIso)}`
    : `${fmtTime(startIso)} → ${fmtTime(endIso)}`;
}

/* -------------------------------------------------------------------- entry */

function entryText(entry) {
  const who = entry.name || entry.email || 'unknown account';
  const at = fmtTime(entry.at);
  switch (entry.kind) {
    case 'identity':
      return `${at} — ${who} signed in to ${PORTAL_LABELS[entry.portal] || entry.portal || 'a portal'}`;
    case 'marks': {
      const count = entry.detail && Number.isFinite(entry.detail.markCount) ? entry.detail.markCount : null;
      return `${at} — ${who} saved Location Review marks on ${PORTAL_LABELS[entry.portal] || entry.portal}${count != null ? ` (${count} marks)` : ''}`;
    }
    case 'handoff':
      return `${at} — ${who} handed off the Rtelogs sign-in for the driver index`;
    case 'alert': {
      const reason = entry.detail && entry.detail.reason ? ` — ${entry.detail.reason}` : '';
      const company = entry.detail && entry.detail.company ? ` (${entry.detail.company})` : '';
      return `${at} — Trucks Guard alert by ${who}${reason}${company}`;
    }
    default:
      return `${at} — ${who}: ${entry.kind}`;
  }
}

function sessionCountsLine(counts) {
  const parts = [];
  if (counts.marks) parts.push(`${counts.marks} mark save${counts.marks === 1 ? '' : 's'}`);
  if (counts.handoff) parts.push(`${counts.handoff} handoff${counts.handoff === 1 ? '' : 's'}`);
  if (counts.alert) parts.push(`${counts.alert} alert${counts.alert === 1 ? '' : 's'}`);
  return parts.join(' · ');
}

/* --------------------------------------------------------------------- page */

export default {
  mount() {
    let running = true;
    let timer = null;

    const page = el('section', { class: 'ui-page', dataset: { page: 'history' } });

    // ---- toolbar
    const pcSelect = select({
      options: [{ value: '', label: 'All PCs' }],
      ariaLabel: 'Filter by PC',
    });
    const portalSelect = select({
      options: [
        { value: '', label: 'All applications' },
        { value: 'rtelogs', label: 'Rtelogs' },
        { value: 'zms', label: 'ZMS' },
      ],
      ariaLabel: 'Filter by application',
    });
    const userSearch = input({
      type: 'search',
      placeholder: 'Filter by user (email or name)',
      ariaLabel: 'Filter by user',
    });
    const refreshBtn = el('button', { class: 'ui-btn ui-btn--secondary', type: 'button', text: 'Refresh' });

    const toolbar = el('div', { class: 'hist-toolbar' },
      el('label', { class: 'hist-field' }, [el('span', { class: 'hist-field-label', text: 'PC' }), pcSelect]),
      el('label', { class: 'hist-field' }, [el('span', { class: 'hist-field-label', text: 'Application' }), portalSelect]),
      el('label', { class: 'hist-field hist-field--grow' }, [el('span', { class: 'hist-field-label', text: 'User' }), userSearch]),
      refreshBtn,
    );

    const statusLine = el('div', { class: 'hist-status' });
    const content = el('div', { class: 'hist-content' });

    page.append(el('div', { class: 'hist-head' },
      el('div', {},
        el('h1', { class: 'hist-title', text: 'PC history' }),
        el('p', {
          class: 'hist-sub',
          text: 'Which PC, at what time, as which user, on which application, did what. '
            + 'A PC is never bound to an employee — the signed-in portal account is the actor.',
        }),
      ),
    ), toolbar, statusLine, content);

    // ---- state
    let devices = [];
    let sessionsCache = new Map(); // deviceId -> sessions (unfiltered)
    let loading = false;

    function deviceLabel(row) {
      return row.label || row.deviceId;
    }

    function matchesFilters(session) {
      const portal = portalSelect.value;
      if (portal && session.portal !== portal) return false;
      const q = userSearch.value.trim().toLowerCase();
      if (q) {
        const hay = `${session.name || ''} ${session.email || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }

    function deviceRow(row) {
      const identities = row.identities && typeof row.identities === 'object' ? row.identities : {};
      const currentUsers = ['rtelogs', 'zms']
        .map((portal) => {
          const identity = identities[portal];
          if (!identity || !identity.email) return null;
          return `${identity.name || identity.email} · ${PORTAL_LABELS[portal]} (${rel(identity.at)})`;
        })
        .filter(Boolean)
        .join('  ·  ');

      const meta = el('div', { class: 'hist-device-meta' },
        el('span', { class: 'hist-mono', text: row.deviceId }),
        el('span', { text: row.ip ? ` · ${row.ip}` : '' }),
        el('span', { text: row.lastActivityAt ? ` · last activity ${rel(row.lastActivityAt)}` : ' · no activity recorded yet' }),
      );

      const head = el('div', { class: 'hist-device-head' },
        el('div', { class: 'hist-device-name' },
          el('span', { text: deviceLabel(row) }),
          row.revokedAt ? badge('revoked', { tone: 'danger' }) : null,
        ),
        meta,
      );

      const users = el('div', { class: 'hist-device-users' },
        el('span', { class: 'hist-muted', text: currentUsers ? `Signed in now: ${currentUsers}` : 'No sign-in seen yet.' }),
        el('span', { class: 'hist-muted', text: `${row.sessionCount || 0} session${(row.sessionCount || 0) === 1 ? '' : 's'} on record` }),
      );

      return el('div', { class: 'hist-device' }, head, users);
    }

    function sessionBlock(session) {
      const portalBadge = badge(PORTAL_LABELS[session.portal] || session.portal || '?', {
        tone: session.portal === 'zms' ? 'warning' : 'success',
      });
      const who = el('span', { class: 'hist-session-user' },
        el('span', { class: 'hist-session-name', text: session.name || session.email || 'Unknown account' }),
        session.name && session.email && session.name !== session.email
          ? el('span', { class: 'hist-session-email', text: session.email })
          : null,
      );
      const summary = el('summary', { class: 'hist-session-summary' },
        portalBadge,
        who,
        el('span', { class: 'hist-session-range', text: fmtRange(session.start, session.end) }),
        el('span', { class: 'hist-session-duration', text: fmtDuration(session.start, session.end) }),
        el('span', { class: 'hist-session-counts', text: sessionCountsLine(session.counts) || 'no server actions' }),
      );

      const feed = el('div', { class: 'hist-entries' });
      for (const entry of session.entries) {
        feed.appendChild(el('div', { class: 'hist-entry' }, entryText(entry)));
      }
      if (session.entriesTruncated) {
        feed.appendChild(el('div', {
          class: 'hist-entry hist-entry--more',
          text: `… ${session.entriesTruncated} older record${session.entriesTruncated === 1 ? '' : 's'} in this session not shown`,
        }));
      }

      const details = el('details', { class: 'hist-session' }, summary, el('div', { class: 'hist-session-body' }, feed));
      return details;
    }

    function renderSessions(deviceId) {
      const sessions = sessionsCache.get(deviceId) || [];
      const host = el('div', { class: 'hist-sessions' });
      const visible = sessions.filter(matchesFilters);
      if (!visible.length) {
        host.appendChild(el('div', { class: 'hist-muted hist-empty-sessions', text: 'No sessions match the filters.' }));
        return host;
      }
      for (const session of visible) host.appendChild(sessionBlock(session));
      return host;
    }

    function render() {
      content.replaceChildren();
      if (!devices.length) {
        content.appendChild(emptyState({
          title: 'No PCs to show.',
          hint: 'History appears once an approved extension reports sign-ins and activity.',
        }));
        return;
      }

      const selected = pcSelect.value;
      const chosen = selected ? devices.filter((d) => d.deviceId === selected) : devices;

      for (const row of chosen) {
        const group = el('div', { class: 'hist-group' });
        group.appendChild(deviceRow(row));
        if (sessionsCache.has(row.deviceId)) {
          group.appendChild(renderSessions(row.deviceId));
        } else {
          group.appendChild(skeleton({ rows: 2, block: true }));
        }
        content.appendChild(group);
      }
    }

    async function loadSessionsFor(deviceId, { silent } = {}) {
      const params = {};
      if (portalSelect.value) params.portal = portalSelect.value;
      try {
        const res = await api.history.device(deviceId, { ...params, limit: 200 });
        sessionsCache.set(deviceId, res && Array.isArray(res.sessions) ? res.sessions : []);
      } catch (err) {
        if (!silent) toast(err && err.message ? err.message : 'Could not load the history.', { kind: 'danger' });
        sessionsCache.set(deviceId, []);
      }
    }

    async function refresh({ silent } = {}) {
      if (loading) return;
      loading = true;
      refreshBtn.disabled = true;
      if (!silent) {
        content.replaceChildren(skeleton({ rows: 4, block: true }));
        statusLine.textContent = '';
      }
      try {
        const overview = await api.history.overview();
        devices = overview && Array.isArray(overview.devices) ? overview.devices : [];

        // Keep the PC selector in sync without losing the current choice.
        const previous = pcSelect.value;
        const options = [{ value: '', label: `All PCs (${devices.length})` }];
        for (const row of devices) {
          options.push({ value: row.deviceId, label: `${deviceLabel(row)}${row.revokedAt ? ' (revoked)' : ''}` });
        }
        pcSelect.replaceChildren();
        for (const option of options) {
          const opt = el('option', { value: option.value, text: option.label });
          pcSelect.appendChild(opt);
        }
        pcSelect.value = options.some((o) => o.value === previous) ? previous : '';

        // Load sessions for what is visible. "All PCs" caps per-PC depth so a
        // fleet with months of history still renders.
        const targets = pcSelect.value ? [pcSelect.value] : devices.map((d) => d.deviceId).slice(0, 50);
        await Promise.allSettled(targets.map((id) => loadSessionsFor(id, { silent: true })));

        statusLine.textContent = overview && overview.generatedAt
          ? `Updated ${fmtTime(overview.generatedAt)} · times shown in your local timezone`
          : '';
        render();
      } catch (err) {
        content.replaceChildren(errorState({
          message: (err && err.message) || 'Could not load the history.',
          retry: () => refresh(),
        }));
      } finally {
        loading = false;
        refreshBtn.disabled = false;
      }
    }

    // ---- events
    pcSelect.addEventListener('change', () => { sessionsCache.clear(); void refresh({ silent: true }); });
    portalSelect.addEventListener('change', () => {
      // The portal filter is applied server-side per PC; refetch what is shown.
      sessionsCache.clear();
      void refresh({ silent: true });
    });
    userSearch.addEventListener('input', () => { if (!loading) render(); });
    refreshBtn.addEventListener('click', () => { void refresh(); });

    const onVisibility = () => {
      if (running && !document.hidden) void refresh({ silent: true });
    };
    document.addEventListener('visibilitychange', onVisibility);
    timer = setInterval(onVisibility, 60000);

    void refresh();

    return {
      el: page,
      unmount() {
        running = false;
        if (timer) clearInterval(timer);
        document.removeEventListener('visibilitychange', onVisibility);
      },
    };
  },
};
