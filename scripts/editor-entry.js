// CodeMirror 6 engine for Code Studio.
// Bundled by scripts/build-ui.mjs -> public/vendor/editor.bundle.js
// Exposes: createEditor, createDiff, languageFor.
// All colors resolve through CSS custom properties, so the console theme
// switches live without rebuilding or remounting anything.

import { EditorState, Compartment } from '@codemirror/state';
import {
  EditorView, keymap, lineNumbers, highlightActiveLineGutter,
  highlightSpecialChars, drawSelection, dropCursor, rectangularSelection,
  crosshairCursor, highlightActiveLine,
} from '@codemirror/view';
import {
  defaultKeymap, history, historyKeymap, indentWithTab, toggleComment,
  moveLineUp, moveLineDown, deleteLine,
} from '@codemirror/commands';
import {
  foldGutter, foldKeymap, indentOnInput, bracketMatching,
  syntaxHighlighting, HighlightStyle, indentUnit,
} from '@codemirror/language';
import {
  search, searchKeymap, highlightSelectionMatches, gotoLine, selectNextOccurrence,
} from '@codemirror/search';
import {
  closeBrackets, closeBracketsKeymap, autocompletion, completionKeymap,
} from '@codemirror/autocomplete';
import { javascript } from '@codemirror/lang-javascript';
import { json, jsonParseLinter } from '@codemirror/lang-json';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { markdown } from '@codemirror/lang-markdown';
import { linter, lintGutter } from '@codemirror/lint';
import { tags } from '@lezer/highlight';
import { MergeView } from '@codemirror/merge';

export function languageFor(path) {
  const name = String(path || '').toLowerCase();
  if (name.endsWith('.json')) return [json(), linter(jsonParseLinter()), lintGutter()];
  if (name.endsWith('.css')) return css();
  if (name.endsWith('.html') || name.endsWith('.htm')) return html();
  if (name.endsWith('.md') || name.endsWith('.markdown')) return markdown();
  if (/\.(js|mjs|cjs|jsx|ts)$/.test(name)) return javascript();
  return [];
}

const highlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier, tags.controlKeyword, tags.operatorKeyword], color: 'var(--c-code-keyword)' },
  { tag: [tags.name, tags.variableName, tags.propertyName, tags.attributeName], color: 'var(--c-code-name)' },
  { tag: [tags.function(tags.variableName), tags.labelName], color: 'var(--c-code-function)' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: 'var(--c-code-string)' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: 'var(--c-code-number)' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: 'var(--c-code-comment)', fontStyle: 'italic' },
  { tag: [tags.operator, tags.punctuation, tags.separator, tags.bracket], color: 'var(--c-code-operator)' },
  { tag: [tags.constant(tags.name), tags.standard(tags.name), tags.color], color: 'var(--c-code-constant)' },
  { tag: [tags.typeName, tags.className, tags.tagName, tags.namespace], color: 'var(--c-code-function)' },
  { tag: tags.invalid, color: 'var(--c-danger, #c22f2f)', textDecoration: 'underline wavy' },
]);

const chrome = EditorView.theme({
  '&': { height: '100%', color: 'var(--c-text-1)', backgroundColor: 'var(--c-surface)', fontSize: '13px' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.6', overflow: 'auto' },
  '.cm-content': { caretColor: 'var(--c-accent, #2f6bff)', padding: '10px 0 40vh 0' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--c-accent, #2f6bff)', borderLeftWidth: '2px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-gutters': {
    backgroundColor: 'var(--c-surface)', color: 'var(--c-text-3)',
    border: 'none', borderRight: '1px solid var(--c-border)', paddingRight: '4px',
  },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--c-text-1)' },
  '.cm-activeLine': { backgroundColor: 'var(--c-hover)' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': {
    backgroundColor: 'color-mix(in srgb, var(--c-accent, #2f6bff) 22%, transparent) !important',
  },
  '.cm-selectionMatch': { backgroundColor: 'color-mix(in srgb, var(--c-warning, #b26205) 24%, transparent)' },
  '.cm-matchingBracket': {
    backgroundColor: 'color-mix(in srgb, var(--c-accent, #2f6bff) 18%, transparent)',
    outline: '1px solid color-mix(in srgb, var(--c-accent, #2f6bff) 45%, transparent)',
  },
  '.cm-foldGutter span': { color: 'var(--c-text-3)', cursor: 'pointer' },
  '.cm-foldPlaceholder': {
    backgroundColor: 'var(--c-active)', border: '1px solid var(--c-border)',
    color: 'var(--c-text-2)', borderRadius: '4px', padding: '0 6px',
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--c-header)', border: '1px solid var(--c-border-strong)',
    color: 'var(--c-text-1)', borderRadius: '8px', boxShadow: '0 8px 24px rgba(0,0,0,.25)',
  },
  '.cm-tooltip-autocomplete ul li[aria-selected]': {
    backgroundColor: 'var(--c-accent, #2f6bff)', color: '#fff',
  },
  '.cm-panels': { backgroundColor: 'var(--c-header)', color: 'var(--c-text-1)', borderColor: 'var(--c-border)' },
  '.cm-panel.cm-search': { padding: '8px 10px', fontFamily: 'var(--font-ui, inherit)', fontSize: '12px' },
  '.cm-panel.cm-search input, .cm-panel.cm-search button': {
    fontFamily: 'inherit', fontSize: '12px', color: 'var(--c-text-1)',
    backgroundColor: 'var(--c-surface)', border: '1px solid var(--c-border-strong)',
    borderRadius: '6px', padding: '3px 8px',
  },
  '.cm-panel.cm-search button:hover': { borderColor: 'var(--c-accent, #2f6bff)' },
  '.cm-panel.cm-search label': { color: 'var(--c-text-2)' },
  '.cm-searchMatch': { backgroundColor: 'color-mix(in srgb, var(--c-warning, #b26205) 30%, transparent)' },
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'color-mix(in srgb, var(--c-accent, #2f6bff) 40%, transparent)',
  },
  '.cm-lintRange-error': { textDecoration: 'underline wavy var(--c-danger, #c22f2f)' },
  '.cm-lint-marker-error': { content: 'none' },
});

function baseExtensions(path, readOnly, onSave, onCursor, onChange) {
  const lang = new Compartment();
  const ro = new Compartment();
  const editable = new Compartment();
  const extensions = [
    lineNumbers(), highlightActiveLineGutter(), highlightSpecialChars(),
    history(), foldGutter(), drawSelection(), dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(), bracketMatching(), closeBrackets(), autocompletion(),
    rectangularSelection(), crosshairCursor(),
    highlightActiveLine(), highlightSelectionMatches(),
    search({ top: true }),
    syntaxHighlighting(highlight, { fallback: true }),
    indentUnit.of('  '), EditorState.tabSize.of(2),
    chrome,
    lang.of(languageFor(path)),
    ro.of(EditorState.readOnly.of(!!readOnly)),
    editable.of(EditorView.editable.of(!readOnly)),
    EditorView.contentAttributes.of({ 'aria-label': 'Code editor', spellcheck: 'false' }),
    keymap.of([
      { key: 'Mod-s', preventDefault: true, run: () => { if (onSave) onSave(); return true; } },
      { key: 'Mod-g', preventDefault: true, run: (v) => { gotoLine(v); return true; } },
      { key: 'Mod-d', preventDefault: true, run: selectNextOccurrence },
      { key: 'Mod-/', preventDefault: true, run: toggleComment },
      { key: 'Alt-ArrowUp', preventDefault: true, run: moveLineUp },
      { key: 'Alt-ArrowDown', preventDefault: true, run: moveLineDown },
      { key: 'Mod-Shift-k', preventDefault: true, run: deleteLine },
      ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap,
      ...historyKeymap, ...foldKeymap, ...completionKeymap,
      indentWithTab,
    ]),
    EditorView.updateListener.of((update) => {
      if (update.docChanged && onChange) onChange(update.state.doc.toString());
      if ((update.selectionSet || update.docChanged) && onCursor) {
        const sel = update.state.selection.main;
        const line = update.state.doc.lineAt(sel.head);
        let selected = 0;
        for (const r of update.state.selection.ranges) selected += r.to - r.from;
        onCursor({ line: line.number, col: sel.head - line.from + 1, selected });
      }
    }),
  ];
  return { extensions, lang, ro, editable };
}

export function createEditor({
  parent, doc = '', path = '', readOnly = false,
  onChange = null, onSave = null, onCursor = null,
} = {}) {
  const conf = baseExtensions(path, readOnly, onSave, onCursor, onChange);
  const view = new EditorView({
    state: EditorState.create({ doc: String(doc == null ? '' : doc), extensions: conf.extensions }),
    parent,
  });
  return {
    view,
    getDoc: () => view.state.doc.toString(),
    setDoc(next) {
      const text = String(next == null ? '' : next);
      if (text === view.state.doc.toString()) return;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
    },
    setPath(next) {
      view.dispatch({ effects: conf.lang.reconfigure(languageFor(next)) });
    },
    setReadOnly(flag) {
      view.dispatch({
        effects: [
          conf.ro.reconfigure(EditorState.readOnly.of(!!flag)),
          conf.editable.reconfigure(EditorView.editable.of(!flag)),
        ],
      });
    },
    focus() { view.focus(); },
    goto(line, col = 1, len = 0) {
      const doc = view.state.doc;
      const n = Math.max(1, Math.min(line || 1, doc.lines));
      const l = doc.line(n);
      const from = Math.min(l.from + Math.max(0, (col || 1) - 1), l.to);
      const to = Math.min(from + Math.max(0, len), l.to);
      view.dispatch({
        selection: { anchor: from, head: to },
        effects: EditorView.scrollIntoView(from, { y: 'center' }),
      });
      view.focus();
    },
    destroy() { view.destroy(); },
  };
}

export function createDiff({ parent, original = '', modified = '', path = '' } = {}) {
  const shared = () => [
    lineNumbers(), foldGutter(), highlightSpecialChars(),
    syntaxHighlighting(highlight, { fallback: true }),
    EditorState.readOnly.of(true), EditorView.editable.of(false),
    chrome, languageFor(path),
  ];
  const merge = new MergeView({
    a: { doc: String(original), extensions: shared() },
    b: { doc: String(modified), extensions: shared() },
    orientation: 'a-b',
    collapseUnchanged: { margin: 3, minSize: 6 },
    parent,
  });
  return { merge, destroy() { merge.destroy(); } };
}