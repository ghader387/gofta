/* firebase-messaging-sw.js — چت کامل
 * نسخه: 1.1.0
 * دیباگ: در Chrome → Application → Service Workers → این فایل
 * یا: chrome://serviceworker-internals/
 */
const SW_VERSION = '1.2.0';
const DEBUG = false; // در production بگذار false

function swLog(...args) {
  if (DEBUG) console.log('[SW ' + SW_VERSION + ']', ...args);
}
function swWarn(...args) {
  console.warn('[SW ' + SW_VERSION + ']', ...args);
}
function swError(...args) {
  console.error('[SW ' + SW_VERSION + ']', ...args);
}

swLog('script evaluating…');

try {
  importScripts('https://www.gstatic.com/firebasejs/10.7.0/firebase-app-compat.js');
  importScripts('https://www.gstatic.com/firebasejs/10.7.0/firebase-messaging-compat.js');
  swLog('Firebase scripts loaded');
} catch (err) {
  swError('importScripts failed', err);
}

// ⚠️ همان کانفیگ index.html را اینجا هم بگذار
const firebaseConfig = {
  apiKey: "AIzaSyD9LhWCVl3DQU8hZCi70yNedgobebcaqgs",
  authDomain: "gofta-ad5e5.firebaseapp.com",
  projectId: "gofta-ad5e5",
  storageBucket: "gofta-ad5e5.firebasestorage.app",
  messagingSenderId: "110736122324",
  appId: "1:110736122324:web:3432af7baa679041593641"
};

let messaging = null;

try {
  if (typeof firebase === 'undefined') {
    swError('firebase global missing after importScripts');
  } else if (firebaseConfig.apiKey === 'YOUR_API_KEY') {
    swWarn('Firebase config is still PLACEHOLDER — push will not work until you set real keys');
    firebase.initializeApp(firebaseConfig);
    messaging = firebase.messaging();
  } else {
    firebase.initializeApp(firebaseConfig);
    messaging = firebase.messaging();
    swLog('Firebase messaging initialized');
  }
} catch (err) {
  swError('Firebase init failed', err && err.message ? err.message : err);
}

// --- Lifecycle (برای دیباگ و آپدیت) ---
self.addEventListener('install', (event) => {
  swLog('install');
  // فوری فعال شو (بعد از SKIP_WAITING از کلاینت هم صدا زده می‌شود)
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  swLog('activate');
  event.waitUntil(
    self.clients.claim().then(() => {
      swLog('clients claimed');
    }).catch((e) => swError('clients.claim failed', e))
  );
});

self.addEventListener('fetch', (event) => {
  // این SW عمداً شبکه را cache نمی‌کند — فقط FCM
  // وجود listener خالی گاهی باعث «no-op fetch» در بعضی ابزارها می‌شود؛ حذف شده.
});

// --- FCM background messages ---
if (messaging) {
  try {
    messaging.onBackgroundMessage((payload) => {
      swLog('onBackgroundMessage', payload);

      if (payload && payload.notification) { swLog('notification payload — shown by FCM'); return; }
      const n = payload.notification || {};
      const d = payload.data || {};
      const title = n.title || d.title || 'پیام جدید';
      const options = {
        body: n.body || d.body || '',
        icon: './icon-192.png',
        badge: './favicon-32.png',
        tag: d.msgId || d.callId || ('chat-' + Date.now()),
        data: d,
        renotify: true,
        actions: [
          { action: 'open', title: 'باز کردن' },
          { action: 'close', title: 'بستن' }
        ]
      };

      if (d.type === 'incoming_call') {
        options.requireInteraction = true;
        options.tag = 'call-' + (d.callId || Date.now());
        options.actions = [
          { action: 'accept_call', title: '✅ قبول' },
          { action: 'reject_call', title: '❌ رد' }
        ];
      }

      return self.registration.showNotification(title, options).then(() => {
        swLog('notification shown:', title);
      }).catch((err) => {
        swError('showNotification failed', err);
      });
    });
    swLog('onBackgroundMessage handler registered');
  } catch (err) {
    swError('onBackgroundMessage setup failed', err);
  }
} else {
  swWarn('messaging not available — background push handler skipped');
}

// --- Notification click ---
self.addEventListener('notificationclick', (event) => {
  swLog('notificationclick', event.action, event.notification && event.notification.data);
  event.notification.close();
  const data = event.notification.data || {};
  const action = event.action;

  if (action === 'close') {
    return;
  }

  if (action === 'reject_call' && data.callId) {
    event.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
        swLog('reject_call → clients', clients.length);
        clients.forEach((client) => {
          client.postMessage({ type: 'REJECT_CALL', callId: data.callId });
        });
      })
    );
    return;
  }

  if (action === 'accept_call' && data.callId) {
    const url = './index.html?incoming_call=' + encodeURIComponent(data.callId) + '&accept=true';
    event.waitUntil(openOrFocus(url, { type: 'INCOMING_CALL_CLICK', callId: data.callId, accept: true }));
    return;
  }

  const urlToOpen = data.roomId
    ? './index.html?room=' + encodeURIComponent(data.roomId)
    : './index.html';
  event.waitUntil(openOrFocus(urlToOpen, null));
});

async function openOrFocus(url, message) {
  const clientsArr = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  swLog('openOrFocus clients=', clientsArr.length, 'url=', url);
  for (const client of clientsArr) {
    if (client.url.includes(self.location.origin) && 'focus' in client) {
      if (message) client.postMessage(message);
      return client.focus();
    }
  }
  if (self.clients.openWindow) {
    return self.clients.openWindow(url);
  }
}

// --- Messages from page ---
self.addEventListener('message', (event) => {
  const data = event.data || {};
  swLog('message from page', data);
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
  if (data.type === 'PING') {
    const src = event.source;
    if (src && src.postMessage) {
      src.postMessage({ type: 'PONG', version: SW_VERSION, time: Date.now() });
    }
  }
  if (data.type === 'DEBUG_STATUS') {
    const src = event.source;
    if (src && src.postMessage) {
      src.postMessage({
        type: 'DEBUG_STATUS_REPLY',
        version: SW_VERSION,
        hasMessaging: !!messaging,
        configPlaceholder: firebaseConfig.apiKey === 'YOUR_API_KEY'
      });
    }
  }
});

swLog('service worker ready (parsed)');
