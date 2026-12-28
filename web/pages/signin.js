import { h } from '../ui.js';
import { api, app, draw } from '../store.js';

let error = '';
let busy = false;
export function signIn() {
  const first = !app.configured;
  const send = async (event) => {
    event.preventDefault();
    const { password, again } = event.target.elements;
    if (first && password.value !== again.value) { error = 'The two passwords are different.'; return draw(); }
    busy = true;
    error = '';
    draw();
    try {
      await api('POST', first ? '/setup' : '/login', { password: password.value });
      busy = false;
      await app.start();
    } catch (err) {
      busy = false;
      error = err.message;
      draw();
    }
  };
  return h('main', { class: 'signin', key: 'signin' }, h('form', { onsubmit: send },
    h('h1', {}, 'ELD Tools'),
    h('p', {}, first ? 'Choose the admin password for this server.' : 'Sign in to see your drivers, your team and the copy messages.'),
    h('input', { type: 'text', name: 'username', autocomplete: 'username', value: 'admin', hidden: true, readonly: true }),
    h('label', {}, 'Password', h('input', { type: 'password', name: 'password', required: true, autofocus: true, minlength: first ? 12 : null, autocomplete: first ? 'new-password' : 'current-password', mount: (node) => node.focus() })),
    first && h('label', {}, 'Password again', h('input', { type: 'password', name: 'again', required: true, autocomplete: 'new-password' })),
    first && h('p', { class: 'hint' }, 'At least 12 characters.'),
    h('p', { class: 'error', role: 'alert' }, error),
    h('button', { class: 'main', disabled: busy }, first ? 'Save and open' : 'Sign in')));
}
