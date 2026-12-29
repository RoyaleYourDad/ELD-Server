(function () {
  try {
    if (window.top === window) return;
  } catch {
    return;
  }

  var match = /^\/tool-files\/([^/]+)\//.exec(location.pathname);
  var localToolId = typeof window.__ELD_TOOL_ID__ === 'string' ? window.__ELD_TOOL_ID__ : '';
  var localMode = !!localToolId;
  var toolId = localToolId || (match ? decodeURIComponent(match[1]) : '');
  var rpcSeq = 0;
  var pending = new Map();
  var runtimeMessageListeners = [];
  var storageChangedListeners = [];

  function rpc(method, args) {
    return new Promise(function (resolve, reject) {
      var id = 'r' + (++rpcSeq);
      var timer = setTimeout(function () {
        if (!pending.has(id)) return;
        pending.delete(id);
        reject(new Error('Tool bridge timeout: ' + method));
      }, 30000);
      pending.set(id, {
        resolve: function (value) {
          clearTimeout(timer);
          resolve(value);
        },
        reject: function (err) {
          clearTimeout(timer);
          reject(err);
        },
      });
      try {
        parent.postMessage({ source: 'eld-tool-popup', kind: 'rpc', id: id, method: method, args: args || {} }, '*');
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err);
      }
    });
  }

  var lastError;
  function callApi(promise, cb) {
    if (typeof cb === 'function') {
      promise.then(
        function (value) {
          lastError = undefined;
          cb(value);
        },
        function (err) {
          lastError = { message: String((err && err.message) || err) };
          cb(undefined);
        }
      );
      return undefined;
    }
    return promise;
  }

  function makeStorageArea(area) {
    return {
      get: function (keys, cb) {
        return callApi(rpc('storage.get', { area: area, keys: keys }), cb);
      },
      set: function (items, cb) {
        return callApi(rpc('storage.set', { area: area, items: items }), cb);
      },
      remove: function (keys, cb) {
        return callApi(rpc('storage.remove', { area: area, keys: keys }), cb);
      },
      clear: function (cb) {
        return callApi(rpc('storage.clear', { area: area }), cb);
      },
    };
  }

  function serializeFetchInit(init) {
    if (!init || typeof init !== 'object') return {};
    var headers = {};
    try {
      if (init.headers instanceof Headers) {
        init.headers.forEach(function (v, k) { headers[k] = v; });
      } else if (init.headers && typeof init.headers === 'object') {
        for (var key of Object.keys(init.headers)) headers[key] = String(init.headers[key]);
      } else if (Array.isArray(init.headers)) {
        for (var pair of init.headers) headers[pair[0]] = String(pair[1]);
      }
    } catch {}
    var body;
    if (typeof init.body === 'string') body = init.body;
    else if (init.body instanceof URLSearchParams) body = init.body.toString();
    else if (init.body != null) {
      try { body = String(init.body); } catch {}
    }
    return {
      method: init.method || 'GET',
      headers: headers,
      body: body,
      credentials: init.credentials || 'omit',
      cache: init.cache || 'no-store',
    };
  }

  function makeResponse(data) {
    var headers = new Headers(data.headers || []);
    return new Response(data.bodyText || '', {
      status: data.status || 200,
      statusText: data.statusText || '',
      headers: headers,
    });
  }

  var nativeFetch = window.fetch ? window.fetch.bind(window) : null;
  window.fetch = function (input, init) {
    var rawUrl = typeof input === 'string' ? input : (input && input.url) || String(input);
    if (/^eld-tool-file:\/\//i.test(rawUrl)) {
      var rest = rawUrl.replace(/^eld-tool-file:\/\/\/?/i, '');
      var slash = rest.indexOf('/');
      var fileTool = slash === -1 ? rest : rest.slice(0, slash);
      var filePath = slash === -1 ? '' : rest.slice(slash + 1);
      try { fileTool = decodeURIComponent(fileTool); } catch {}
      try { filePath = decodeURIComponent(filePath.split('?')[0].split('#')[0]); } catch {}
      return rpc('toolFile.read', { toolId: fileTool, path: filePath }).then(function (text) {
        return makeResponse({
          status: 200,
          statusText: 'OK',
          headers: [['content-type', 'text/plain; charset=utf-8']],
          bodyText: typeof text === 'string' ? text : (text && text.bodyText) || '',
        });
      });
    }
    var url;
    try {
      url = new URL(rawUrl, location.href);
    } catch {
      return Promise.reject(new TypeError('Invalid URL: ' + rawUrl));
    }
    if (url.origin === location.origin && nativeFetch) return nativeFetch(input, init);
    return rpc('fetch', { url: url.href, init: serializeFetchInit(init) }).then(makeResponse);
  };

  function dispatchRuntimeMessage(message, sender, id) {
    var responded = false;
    var pendingAsync = false;
    function sendResponse(value) {
      if (responded) return;
      responded = true;
      parent.postMessage({ source: 'eld-tool-popup', kind: 'event-result', id: id, responded: true, response: value }, '*');
    }
    for (var i = 0; i < runtimeMessageListeners.length; i += 1) {
      try {
        var result = runtimeMessageListeners[i](message, sender, sendResponse);
        if (result === true) pendingAsync = true;
        else if (result && typeof result.then === 'function') {
          pendingAsync = true;
          result.then(function (value) {
            if (value !== undefined) sendResponse(value);
          }, function (err) {
            sendResponse({ ok: false, error: String((err && err.message) || err) });
          });
        } else if (result !== undefined) {
          sendResponse(result);
        }
      } catch (err) {
        sendResponse({ ok: false, error: String((err && err.message) || err) });
      }
    }
    if (!pendingAsync && !responded) {
      parent.postMessage({ source: 'eld-tool-popup', kind: 'event-result', id: id, responded: false }, '*');
    }
  }

  var chromeObj = {
    runtime: {
      get lastError() {
        return lastError;
      },
      sendMessage: function (message, cb) {
        return callApi(rpc('runtime.sendMessage', { message: message }), cb);
      },
      getURL: function (path) {
        var rel = String(path || '').replace(/^\/+/, '');
        if (localMode) return 'eld-tool-file:///' + encodeURIComponent(toolId) + '/' + rel;
        return new URL('/tool-files/' + encodeURIComponent(toolId) + '/' + rel, location.origin).href;
      },
      onMessage: {
        addListener: function (fn) {
          if (typeof fn === 'function' && runtimeMessageListeners.indexOf(fn) === -1) runtimeMessageListeners.push(fn);
        },
        removeListener: function (fn) {
          var idx = runtimeMessageListeners.indexOf(fn);
          if (idx !== -1) runtimeMessageListeners.splice(idx, 1);
        },
      },
    },
    storage: {
      local: makeStorageArea('local'),
      session: makeStorageArea('session'),
      onChanged: {
        addListener: function (fn) {
          if (typeof fn === 'function' && storageChangedListeners.indexOf(fn) === -1) storageChangedListeners.push(fn);
        },
        removeListener: function (fn) {
          var idx = storageChangedListeners.indexOf(fn);
          if (idx !== -1) storageChangedListeners.splice(idx, 1);
        },
      },
    },
    tabs: {
      query: function (query, cb) {
        return callApi(rpc('tabs.query', { query: query }), cb);
      },
      create: function (props, cb) {
        return callApi(rpc('tabs.create', { props: props }), cb);
      },
      update: function (tabId, props, cb) {
        return callApi(rpc('tabs.update', { tabId: tabId, props: props }), cb);
      },
      sendMessage: function (tabId, message, cb) {
        return callApi(rpc('tabs.sendMessage', { tabId: tabId, message: message }), cb);
      },
    },
    scripting: {
      executeScript: function (options, cb) {
        var safe = {};
        if (options && typeof options === 'object') {
          for (var key of Object.keys(options)) {
            if (key === 'func') {
              safe.func = typeof options.func === 'function' ? options.func.toString() : '';
            } else {
              safe[key] = options[key];
            }
          }
        }
        return callApi(rpc('scripting.executeScript', { options: safe }), cb);
      },
    },
  };

  try {
    Object.defineProperty(window, 'chrome', { value: chromeObj, configurable: true, writable: true });
  } catch {
    window.chrome = chromeObj;
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || data.source !== 'eld-ext-parent') return;
    if (data.kind === 'rpc-result') {
      var entry = pending.get(data.id);
      if (!entry) return;
      pending.delete(data.id);
      if (data.ok) entry.resolve(data.result);
      else entry.reject(new Error(data.error || 'RPC failed'));
      return;
    }
    if (data.kind === 'event') {
      if (data.name === 'storage.onChanged') {
        var changes = (data.payload && data.payload.changes) || {};
        var area = (data.payload && data.payload.area) || 'local';
        for (var i = 0; i < storageChangedListeners.length; i += 1) {
          try { storageChangedListeners[i](changes, area); } catch {}
        }
        parent.postMessage({ source: 'eld-tool-popup', kind: 'event-result', id: data.id, responded: false }, '*');
        return;
      }
      if (data.name === 'runtime.message') {
        var payload = data.payload || {};
        dispatchRuntimeMessage(payload.message, payload.sender || {}, data.id);
      }
    }
  });

  function reportHeight() {
    try {
      var body = document.body;
      var h = body ? body.offsetHeight : 0;
      parent.postMessage({ source: 'eld-tool-popup', kind: 'resize', height: h }, '*');
    } catch {}
  }
  try {
    var ro = new ResizeObserver(reportHeight);
    // This script runs before the body exists.
    var watch = function () { ro.observe(document.body); reportHeight(); };
    if (document.body) watch();
    else document.addEventListener('DOMContentLoaded', watch);
    window.addEventListener('load', reportHeight);
    setTimeout(reportHeight, 100);
    setTimeout(reportHeight, 400);
    setInterval(reportHeight, 1200);
  } catch {
    setTimeout(reportHeight, 300);
  }

  parent.postMessage({ source: 'eld-tool-popup', kind: 'ready', toolId: toolId }, '*');
})();
