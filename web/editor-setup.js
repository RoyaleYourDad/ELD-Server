import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { bracketMatching, foldGutter, indentOnInput } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { drawSelection, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';

export const basicSetup = ({ plain }) => [
  history(), drawSelection(), search({ top: true }), keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
  plain ? [] : [lineNumbers(), foldGutter(), highlightActiveLine(), highlightActiveLineGutter(), indentOnInput(), bracketMatching(), highlightSelectionMatches()],
];
