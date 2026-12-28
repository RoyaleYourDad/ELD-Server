// The code editor. Loaded only on the pages that need it.
import { basicSetup } from './editor-setup.js';
import { EditorState } from '@codemirror/state';
import { Decoration, EditorView, MatchDecorator, ViewPlugin, WidgetType, keymap } from '@codemirror/view';
import { explain } from './fields.js';
import { indentWithTab } from '@codemirror/commands';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { unifiedMergeView } from '@codemirror/merge';
import { javascript } from '@codemirror/lang-javascript';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { tags as t } from '@lezer/highlight';

const LANGUAGES = { js: javascript, mjs: javascript, css, html, json, md: markdown };
const colors = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword], color: 'var(--code-key)' }, { tag: [t.string, t.special(t.string), t.regexp], color: 'var(--code-text)' },
  { tag: [t.number, t.bool, t.null], color: 'var(--code-number)' }, { tag: [t.comment, t.meta], color: 'var(--soft)', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.propertyName, t.tagName, t.className], color: 'var(--code-name)' },
]);
const fields = new MatchDecorator({ regexp: /\{\{[^}\n]*\}\}/g, decoration: Decoration.mark({ class: 'cm-field' }) });
// Shows "Pickup place" where the text has {{pickup.latest.location}}.
class Chip extends WidgetType {
  constructor(code) { super(); this.code = code; }
  eq(other) { return other.code === this.code; }
  toDOM() {
    const { kind, name } = explain(this.code);
    return Object.assign(document.createElement('span'), { className: `chip ${kind}`, textContent: name, title: this.code });
  }
  ignoreEvent() { return false; }
}
const chips = new MatchDecorator({ regexp: /\{\{[^}\n]*\}\}/g, decoration: ([code]) => Decoration.replace({ widget: new Chip(code) }) });
const showChips = ViewPlugin.define((view) => ({ marks: chips.createDeco(view), update(u) { this.marks = chips.updateDeco(u, this.marks); } }), {
  decorations: (v) => v.marks,
  // The cursor and Backspace treat a chip as one letter.
  provide: (plugin) => EditorView.atomicRanges.of((view) => view.plugin(plugin)?.marks || Decoration.none),
});
const showFields = ViewPlugin.define((view) => ({ marks: fields.createDeco(view), update(u) { this.marks = fields.updateDeco(u, this.marks); } }), { decorations: (v) => v.marks });

export function editor(parent, { text, name = '', template = false, codes = false, before = null, readOnly = false, onchange, onsave }) {
  const language = LANGUAGES[name.split('.').pop()];
  const view = new EditorView({
    parent,
    state: EditorState.create({ doc: text, extensions: [
      basicSetup({ plain: template }), syntaxHighlighting(colors), language ? language() : [], template ? [codes ? showFields : showChips, EditorView.lineWrapping] : [],
      before === null ? [] : unifiedMergeView({ original: before, mergeControls: false, collapseUnchanged: { margin: 3, minSize: 6 } }),
      EditorState.readOnly.of(readOnly), EditorView.contentAttributes.of({ 'aria-label': name || 'Text' }),
      keymap.of([{ key: 'Mod-s', preventDefault: true, run: () => { onsave?.(); return true; } }, ...(template ? [] : [indentWithTab])]),
      EditorView.updateListener.of((u) => { if (u.docChanged) onchange?.(u.state.doc.toString()); }),
    ] }),
  });
  return {
    view,
    insert(words) { view.dispatch(view.state.replaceSelection(words)); view.focus(); },
    set(next) { if (view.state.doc.toString() !== next) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next } }); },
    destroy: () => view.destroy(),
  };
}
