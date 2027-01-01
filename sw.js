/* sw.js - index.html用。更新日：2027-01-01
   index.html、audio-fix.js、WAVと同じフォルダに配置してください。 */
const SHELL = 'bb-timer-shell-v20270101-auto-1';
const AUDIO = 'bb-timer-audio-v20261010'; // audio-fix.jsと一致させる
const ROOT = new URL('./', self.registration.scope).href;
const TIMER = new URL('index.html', ROOT).href;
const PATCH = new URL('audio-fix.js', ROOT).href;
const AUDIO_FILES = [
  ...Array.from({length:50}, (_, i) => `${i + 1}.wav`),
  'bubble.wav', 'fuwafuwa.wav', 'バブル.wav', 'ふわふわ.wav'
];

function completeAudio(response) {
  return response && response.ok && response.status !== 206
    && !/text\/html/i.test(response.headers.get('content-type') || '');
}

async function preserveAudio(file, cache, oldKeys) {
  const url = new URL(file, ROOT).href;
  // Retain old offline audio before trying to update it from the network.
  if (!await cache.match(url)) {
    for (const key of oldKeys) {
      const old = await (await caches.open(key)).match(url);
      if (completeAudio(old)) { await cache.put(url, old); break; }
    }
  }
  try {
    const response = await fetch(new Request(url, {cache:'reload'}));
    if (completeAudio(response)) await cache.put(url, response);
  } catch (_) { /* Missing optional audio must not cancel installation. */ }
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    // The integrated index.html contains the complete audio implementation.
    await cache.addAll([new Request(TIMER, {cache:'reload'})]);
    for (const file of ['./','manifest.json','audio-fix.js']) {
      try { await cache.add(new Request(new URL(file, ROOT).href, {cache:'reload'})); } catch (_) {}
    }
    const audioCache = await caches.open(AUDIO);
    const oldKeys = (await caches.keys()).filter(k => k.startsWith('fuwafuwa-timer-cache-'));
    // Four parallel downloads, rather than 54 simultaneous downloads.
    for (let i = 0; i < AUDIO_FILES.length; i += 4) {
      await Promise.all(AUDIO_FILES.slice(i, i + 4).map(file => preserveAudio(file, audioCache, oldKeys)));
    }
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    // Delete only our own obsolete shell. Preserve audio and other apps' caches.
    await Promise.all(keys.filter(k => k.startsWith('bb-timer-shell-') && k !== SHELL).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

// 実際に表示したHTMLの元データに指紋を付ける。キャッシュには元のHTMLだけを保存。
// これによりHTMLの手修正も検知でき、バージョン番号を毎回書き換える必要がない。
async function withTimerSourceHash(response, isEntry) {
  if (!isEntry || !response || !response.ok ||
      !/text\/html/i.test(response.headers.get('content-type') || '')) return response;
  try {
    const bytes = await response.clone().arrayBuffer();
    const html = new TextDecoder().decode(bytes);
    if (!/<\/head\s*>/i.test(html)) return response;
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('');
    const tagged = html.replace(/<\/head\s*>/i, '<meta name="bb-timer-source-hash" content="' + hash + '"></head>');
    const headers = new Headers(response.headers);
    // 新しい本文に古いバイト数や圧縮情報を引き継がない。
    for (const name of ['content-length','content-encoding','etag','content-md5','digest']) headers.delete(name);
    return new Response(tagged, {status:response.status, statusText:response.statusText, headers});
  } catch (_) {
    // 指紋取得に失敗しても既存画面は必ず返す。
    return response;
  }
}

self.addEventListener('fetch', event => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || !url.href.startsWith(ROOT)) return;
  const isEntryPath = url.pathname === new URL(ROOT).pathname ||
    url.pathname === new URL(TIMER).pathname;
  // 営業終了時の更新確認はネットワークのみ。キャッシュへの保存・フォールバックを禁止。
  if (isEntryPath && url.searchParams.has('__bb_timer_update_check')) return;
  const isEntry = req.mode === 'navigate' && isEntryPath;
  // The patched Web Audio player reads full files from AUDIO directly.
  // Leave partial media requests to the browser; never store a partial response.
  if (req.headers.has('range')) return;
  if (/\.wav$/i.test(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(AUDIO);
      const saved = await cache.match(req);
      if (completeAudio(saved)) return saved;
      try {
        const response = await fetch(req);
        if (completeAudio(response)) await cache.put(req, response.clone()).catch(() => {});
        return response;
      } catch (_) { return new Response('', {status:503}); }
    })());
    return;
  }
  event.respondWith((async () => {
    const cache = await caches.open(SHELL);
    try {
      // 起動・再読み込み時はHTTPキャッシュに頼らず最新版を取得。
      // 通信不可のときだけ保存済みのアプリを使う。
      const response = await fetch(req, {cache:'no-store'});
      if (response.ok) {
        await cache.put(req, response.clone()).catch(() => {});
        // / と /index.html の両方から同じ最新HTMLをオフラインで開けるようにする。
        if (isEntry && /text\/html/i.test(response.headers.get('content-type') || '')) {
          await cache.put(TIMER, response.clone()).catch(() => {});
          await cache.put(ROOT, response.clone()).catch(() => {});
        }
      } else if (req.mode === 'navigate' && response.status >= 500) {
        const saved = await cache.match(req) || await cache.match(TIMER);
        if (saved) return withTimerSourceHash(saved, isEntry);
      }
      return withTimerSourceHash(response, isEntry);
    } catch (error) {
      const saved = await cache.match(req);
      if (saved) return withTimerSourceHash(saved, isEntry);
      if (req.mode === 'navigate') {
        const home = await cache.match(TIMER);
        if (home) return withTimerSourceHash(home, isEntry);
      }
      throw error;
    }
  })());
});



