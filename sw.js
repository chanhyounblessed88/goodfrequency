(function () {
  'use strict';

  var CACHE_NAME = 'meditation-tuner-pwa-v29';
  var PRECACHE_URLS = [
    './index.html',
    './styles.css',
    './audio-engine.js',
    './app.js',
    './pwa-register.js',
    './manifest.webmanifest',
    './icon-512.png'
  ];

  function normalizeCacheKey(requestOrUrl) {
    if (typeof requestOrUrl === 'string') {
      return requestOrUrl;
    }
    try {
      var parsed = new URL(requestOrUrl.url);
      return parsed.origin + parsed.pathname;
    } catch (e) {
      return requestOrUrl;
    }
  }

  function matchCurrentCache(cacheKey) {
    return caches.open(CACHE_NAME).then(function (cache) {
      return cache.match(cacheKey, { ignoreSearch: true });
    });
  }

  function refreshCacheInBackground(request, cacheKey) {
    var key = normalizeCacheKey(cacheKey);
    return fetch(request).then(function (response) {
      if (response && response.ok && response.type === 'basic') {
        var copy = response.clone();
        return caches.open(CACHE_NAME).then(function (cache) {
          return cache.put(key, copy);
        });
      }
      return undefined;
    }).catch(function () {
      // Offline / local server stopped — silently keep cached version
    });
  }

  self.addEventListener('install', function (event) {
    event.waitUntil(
      caches.open(CACHE_NAME).then(function (cache) {
        return cache.addAll(PRECACHE_URLS);
      }).then(function () {
        return self.skipWaiting();
      })
    );
  });

  self.addEventListener('activate', function (event) {
    event.waitUntil(
      caches.keys().then(function (keys) {
        return Promise.all(
          keys.map(function (key) {
            if (key !== CACHE_NAME) {
              return caches.delete(key);
            }
            return Promise.resolve();
          })
        );
      }).then(function () {
        return self.clients.claim();
      })
    );
  });

  self.addEventListener('fetch', function (event) {
    var request = event.request;
    if (request.method !== 'GET') {
      return;
    }

    var url;
    try {
      url = new URL(request.url);
    } catch (e) {
      return;
    }

    if (url.origin !== self.location.origin) {
      return;
    }

    if (request.mode === 'navigate') {
      event.respondWith(
        matchCurrentCache('./index.html').then(function (cachedIndex) {
          if (cachedIndex) {
            event.waitUntil(refreshCacheInBackground('./index.html', './index.html'));
            return cachedIndex;
          }
          return fetch('./index.html').then(function (networkResponse) {
            if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
              var clone = networkResponse.clone();
              event.waitUntil(
                caches.open(CACHE_NAME).then(function (cache) {
                  return cache.put('./index.html', clone);
                })
              );
            }
            return networkResponse;
          }).catch(function () {
            return new Response('', { status: 503, statusText: 'Offline' });
          });
        })
      );
      return;
    }

    var assetKey = normalizeCacheKey(request);
    event.respondWith(
      matchCurrentCache(assetKey).then(function (cached) {
        if (cached) {
          event.waitUntil(refreshCacheInBackground(request, assetKey));
          return cached;
        }
        return fetch(request).then(function (networkResponse) {
          if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
            var clone = networkResponse.clone();
            event.waitUntil(
              caches.open(CACHE_NAME).then(function (cache) {
                return cache.put(assetKey, clone);
              })
            );
          }
          return networkResponse;
        }).catch(function () {
          return new Response('', { status: 503, statusText: 'Offline' });
        });
      })
    );
  });
})();
