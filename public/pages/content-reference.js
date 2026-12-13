/**
 * Content page — in-UI template reference.
 *
 * The wording is derived from server/docs/TEMPLATES.md, which in turn is
 * derived from tools/copy-info/lib/template-renderer.js. If the engine
 * changes, update the docs first and mirror the change here.
 *
 * The panel is a plain, collapsible card that lives in the editor column.
 * It is not a drawer or a modal: it never covers the editor, so the sticky
 * Save bar stays reachable while inserting variables.
 */
import { el, input } from '../primitives.js';

// Generated from tools/copy-info/lib/default-templates.js VARIABLE_CATALOG. Regenerate when the catalog changes.
export const VARIABLE_GROUPS = [
  {
    group: 'Operator',
    vars: [
      'operator.id',
      'operator.firstName',
      'operator.lastName',
      'operator.fullName',
      'operator.uid'
    ]
  },
  {
    group: 'Vehicle',
    vars: [
      'vehicle.truckNumber',
      'vehicle.uid'
    ]
  },
  {
    group: 'Company',
    vars: [
      'company.id'
    ]
  },
  {
    group: 'Current state',
    vars: [
      'current.status',
      'current.statusSinceDateTime',
      'current.statusSinceDate',
      'current.statusSinceTime',
      'current.location',
      'current.coordinates',
      'current.timezone',
      'current.trailer',
      'current.document',
      'current.hasLoad',
      'current.dateTime',
      'current.date',
      'current.time'
    ]
  },
  {
    group: 'Shift',
    vars: [
      'shift.latest.start.location',
      'shift.latest.start.coordinates',
      'shift.latest.start.date',
      'shift.latest.start.time',
      'shift.latest.start.dateTime',
      'shift.latest.start.timezone',
      'shift.latest.end.date',
      'shift.latest.end.time',
      'shift.latest.end.dateTime',
      'shift.latest.pti.time',
      'shift.latest.pti.location',
      'shift.previous.start.location',
      'shift.previous.start.date',
      'shift.previous.start.time'
    ]
  },
  {
    group: 'Shift reset',
    vars: [
      'reset.latest.type',
      'reset.latest.start.date',
      'reset.latest.start.time',
      'reset.latest.start.dateTime',
      'reset.latest.end.date',
      'reset.latest.end.time',
      'reset.latest.end.dateTime',
      'reset.latest.duration',
      'reset.latest.location',
      'reset.latest.coordinates',
      'reset.latest.dateRangeSmart',
      'reset.latest.dateTimeRangeSmart',
      'reset.latest.ordinalDateRange',
      'reset.previous.dateRangeSmart',
      'reset.previous.duration'
    ]
  },
  {
    group: 'Cycle',
    vars: [
      'cycle.latest.anchor.dateTime',
      'cycle.latest.anchor.date',
      'cycle.latest.anchor.time',
      'cycle.latest.anchor.ordinalDateTime',
      'cycle.latest.reset.start.dateTime',
      'cycle.latest.reset.end.dateTime',
      'cycle.latest.reset.duration',
      'cycle.latest.reset.location',
      'cycle.latest.reset.coordinates',
      'cycle.latest.reset.dateRangeSmart',
      'cycle.latest.reset.dateTimeRangeSmart',
      'cycle.latest.reset.ordinalDateRange',
      'cycle.previous.reset.dateRangeSmart'
    ]
  },
  {
    group: 'Pickup',
    vars: [
      'pickup.latest.location',
      'pickup.latest.coordinates',
      'pickup.latest.date',
      'pickup.latest.time',
      'pickup.latest.dateTime',
      'pickup.latest.ordinalDateTime',
      'pickup.latest.index',
      'pickup.latest.timezone',
      'pickup.latest.trailer',
      'pickup.latest.document',
      'pickup.latest.confidence',
      'pickup.latest.kind',
      'pickup.count',
      'pickup.multi',
      'pickup.single',
      'pickup.list',
      'pickup.total',
      'pickup.allList',
      'pickup.load.count',
      'pickup.load.document',
      'pickup.previous.location',
      'pickup.previous.date',
      'pickup.previous.time',
      'pickup.lastOfDay.location',
      'pickup.firstOfDay.location'
    ]
  },
  {
    group: 'Delivery',
    vars: [
      'delivery.latest.location',
      'delivery.latest.coordinates',
      'delivery.latest.date',
      'delivery.latest.time',
      'delivery.latest.dateTime',
      'delivery.latest.timezone',
      'delivery.latest.trailer',
      'delivery.latest.document',
      'delivery.latest.loadNumber',
      'delivery.latest.index',
      'delivery.latest.confidence',
      'delivery.previous.location',
      'delivery.lastOfDay.location'
    ]
  },
  {
    group: 'Fuel / PTI',
    vars: [
      'fuel.latest.location',
      'fuel.latest.date',
      'fuel.latest.time',
      'fuel.latest.dateTime',
      'fuel.latest.coordinates',
      'fuel.previous.location',
      'pti.latest.location',
      'pti.latest.date',
      'pti.latest.time',
      'pti.latest.dateTime',
      'pti.latest.duration'
    ]
  },
  {
    group: 'Trailer / Document',
    vars: [
      'trailer.current',
      'trailer.rawCurrent',
      'document.current',
      'document.rawCurrent'
    ]
  },
  {
    group: 'Certification',
    vars: [
      'certification.latest.signedAt',
      'certification.latest.certifiedDay',
      'certification.latest.signature',
      'certification.status'
    ]
  },
  {
    group: 'Profile',
    vars: [
      'profile.display',
      'profile.status',
      'profile.formNumber'
    ]
  },
  {
    group: 'Totals & days',
    vars: [
      'totals.window.driving',
      'totals.window.onStatus',
      'totals.window.onDutyInclusive',
      'totals.window.off',
      'totals.window.sleep',
      'totals.window.days'
    ]
  }
];

/** The four constructs the engine understands, nothing else. */
export const TEMPLATE_SYNTAX = [
  {
    syntax: '{{path}}',
    meaning: 'Print a value from the root facts object. Missing, null or empty prints N/A.',
    example: '{{operator.fullName}}',
    output: 'Suk Raj Magar',
  },
  {
    syntax: '{{path | default:"text"}}',
    meaning: 'Fallback for null, undefined or "". Every other value, including 0 and false, prints normally.',
    example: '{{current.trailer | default:"none"}}',
    output: 'none',
  },
  {
    syntax: '{{#if path}}…{{/if}}',
    meaning: 'Render the body only when path is truthy. The test always reads the root, even inside a loop.',
    example: '{{#if pickup.multi}}Multi-pickup{{/if}}',
    output: 'Multi-pickup',
  },
  {
    syntax: '{{#each path}}…{{/each}}',
    meaning: 'Repeat the body once per array element. Nothing prints for non-arrays.',
    example: '{{#each pickup.list}}{{this.label}}\n{{/each}}',
    output: 'Pick up #1\nPick up #2',
  },
  {
    syntax: '{{this.field}}',
    meaning: 'Inside #each, read a field from the current item. A bare path reads the root instead.',
    example: '{{#each pickup.list}}{{this.location}}{{/each}}',
    output: '4.68 mi N of Belleville, MI',
  },
];

/**
 * What the engine does not support, plus the traps that surprise authors.
 * Kept as one list because both belong in the panel's "Gotchas" section.
 */
export const TEMPLATE_LIMITS = [
  {
    label: 'No else, unless, or with',
    detail: 'Only #if and #each exist. Use a second #if on the inverse boolean instead.',
  },
  {
    label: 'No comparisons, arithmetic, or helpers',
    detail: 'There is no ==, >, +, or function call. Use the boolean paths the engine already provides.',
  },
  {
    label: 'No @index, comments, or bracket indexing',
    detail: '{{@index}} and {{! note }} print N/A. Use {{pickup.list.0.label}} instead of brackets.',
  },
  {
    label: 'default: only fires on null, undefined, or ""',
    detail: 'A 0, false, [], or {} is printed as-is, so default: cannot hide them.',
  },
  {
    label: 'A bare path inside #each reads the ROOT',
    detail: 'Use {{this.field}} for the current item; {{field}} looks the name up at the root and prints N/A.',
  },
  {
    label: 'Unknown closers leak N/A',
    detail: '{{/unless}} and {{/if x}} are not close tags; they parse as variables and print N/A.',
  },
  {
    label: '#if and #each need a literal space',
    detail: '{{#if path}} works; {{#if<TAB>path}} or a line break after the keyword is literal text.',
  },
];

/** Paths that always render N/A — disabled in the picker. */
export const UNUSABLE_VARS = [
  'delivery.latest.loadNumber',
  'profile.formNumber',
  'certification.latest.signature',
];

export const UNUSABLE_VAR_REASONS = {
  'delivery.latest.loadNumber': 'Always renders N/A: the API does not provide a load number.',
  'profile.formNumber': 'Always renders N/A: the API does not provide a form number.',
  'certification.latest.signature': 'Always renders N/A: this is an internal file path, not display text.',
};

/** Paths that are arrays and can be used with #each. */
export const ARRAY_VARS = ['pickup.list', 'pickup.allList', 'pickup.loads', 'days'];

const unusableSet = new Set(UNUSABLE_VARS);
const arraySet = new Set(ARRAY_VARS);

function section(name, summary, open) {
  const details = el('details', { class: 'content-ref-section', attrs: { 'data-ref-section': name } });
  details.open = !!open;
  const head = el('summary', { class: 'content-ref-summary' }, summary);
  details.appendChild(head);
  return details;
}

function syntaxBody() {
  const body = el('div', { class: 'content-ref-body' });
  for (const entry of TEMPLATE_SYNTAX) {
    const row = el('div', { class: 'content-ref-entry' });
    row.appendChild(el('code', { class: 'content-ref-code', text: entry.syntax }));
    row.appendChild(el('div', { class: 'content-ref-text', text: entry.meaning }));
    const example = el('div', { class: 'content-ref-example' });
    example.append(
      el('code', { class: 'content-ref-code', text: entry.example }),
      el('span', { class: 'content-ref-arrow', text: '\u2192', attrs: { 'aria-hidden': 'true' } }),
      el('code', { class: 'content-ref-code content-ref-output', text: entry.output }),
    );
    row.appendChild(example);
    body.appendChild(row);
  }
  return body;
}

function gotchaBody() {
  const list = el('ul', { class: 'content-ref-body content-ref-limits' });
  for (const entry of TEMPLATE_LIMITS) {
    const item = el('li', { class: 'content-ref-limit' });
    item.append(
      el('span', { class: 'content-ref-limit-label', text: entry.label }),
      el('span', { class: 'content-ref-text', text: entry.detail }),
    );
    list.appendChild(item);
  }
  return list;
}

/**
 * Build the reference panel. Returns `{ el, dispose }`; `dispose` removes the
 * listeners this panel owns (there are none on document/window, but the
 * contract keeps callers honest and future-proof).
 */
export function buildReferencePanel({ onInsert } = {}) {
  const insert = typeof onInsert === 'function' ? onInsert : () => {};

  const panel = el('section', {
    class: 'content-ref',
    attrs: { 'data-reference-panel': 'true', 'aria-label': 'Template reference' },
  });

  panel.appendChild(el('div', {
    class: 'content-ref-intro',
    text: 'Click a variable to insert it at the cursor. Arrays insert an #each loop.',
  }));

  const searchWrap = el('div', { class: 'content-ref-search' });
  const search = input({
    placeholder: 'Filter variables',
    ariaLabel: 'Filter template variables',
    autocomplete: 'off',
    onInput: applyFilter,
  });
  search.dataset.refSearch = 'true';
  searchWrap.appendChild(search);
  panel.appendChild(searchWrap);

  const syntax = section('syntax', 'Syntax', true);
  syntax.appendChild(syntaxBody());
  panel.appendChild(syntax);

  const gotchas = section('gotchas', 'Gotchas', false);
  gotchas.appendChild(gotchaBody());
  panel.appendChild(gotchas);

  const variables = section('variables', 'Variables', false);
  const varBody = el('div', { class: 'content-ref-body content-ref-variables' });

  const groups = [];
  const chips = [];

  for (const group of VARIABLE_GROUPS) {
    const groupNode = el('div', { class: 'content-ref-group' });
    groupNode.appendChild(el('div', { class: 'content-ref-group-name', text: group.group }));
    const chipRow = el('div', { class: 'content-ref-chips' });
    const groupChips = [];

    for (const path of group.vars) {
      const isArray = arraySet.has(path);
      const unusable = unusableSet.has(path);
      const title = unusable
        ? UNUSABLE_VAR_REASONS[path] || 'Always renders N/A.'
        : isArray
          ? `Array — inserts an #each loop over ${path}`
          : `Insert {{${path} | default:"N/A"}}`;

      const chip = el('button', {
        class: `content-ref-chip${isArray ? ' is-array' : ''}`,
        type: 'button',
        title,
        disabled: unusable,
        attrs: {
          'data-var-path': path,
          'aria-label': isArray
            ? `Insert an #each loop over ${path}`
            : unusable
              ? `${path} — ${UNUSABLE_VAR_REASONS[path] || 'always renders N/A'}`
              : `Insert ${path}`,
        },
      }, el('span', { class: 'content-ref-chip-path', text: path }));

      if (isArray) {
        chip.appendChild(el('span', {
          class: 'content-ref-chip-mark',
          text: 'each',
          attrs: { 'aria-hidden': 'true' },
        }));
      }

      chip.addEventListener('click', () => {
        if (chip.disabled) return;
        insert(path);
      });

      chipRow.appendChild(chip);
      groupChips.push({ path, node: chip });
      chips.push({ path, node: chip });
    }

    groupNode.appendChild(chipRow);
    varBody.appendChild(groupNode);
    groups.push({ group, node: groupNode, chips: groupChips });
  }

  const empty = el('div', {
    class: 'content-ref-empty',
    text: 'No variables match this filter.',
    hidden: true,
    attrs: { role: 'status' },
  });
  varBody.appendChild(empty);
  variables.appendChild(varBody);
  panel.appendChild(variables);

  function applyFilter() {
    const query = search.value.trim().toLowerCase();
    let visibleCount = 0;
    for (const group of groups) {
      let groupVisible = 0;
      for (const chip of group.chips) {
        const matches = !query || chip.path.toLowerCase().includes(query);
        chip.node.hidden = !matches;
        if (matches) groupVisible += 1;
      }
      group.node.hidden = groupVisible === 0;
      visibleCount += groupVisible;
    }
    empty.hidden = visibleCount !== 0;
    /* Reaching for a variable while searching should reveal the results, but
       clearing the box must not force the section open again. */
    if (query) variables.open = true;
  }

  let disposed = false;
  return {
    el: panel,
    dispose() {
      if (disposed) return;
      disposed = true;
      search.removeEventListener('input', applyFilter);
      panel.remove();
    },
  };
}
