// Applies the saved theme before first paint. Loaded as an external script so
// the console can keep a strict script-src 'self' CSP.
try {
  var t = localStorage.getItem('theme');
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
} catch (e) {
  // ignore storage errors
}
