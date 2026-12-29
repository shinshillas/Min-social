// === ОБЛАЧНАЯ БАЗА FIREBASE ДЛЯ MIN ===
const FIREBASE_HOST = 'minsk-social-default-rtdb.asia-southeast1';
const FIREBASE_URL = 'https://' + FIREBASE_HOST + '.firebasedatabase.app';
const CLOUD_KEYS = ['min_users', 'min_posts', 'min_pm', 'min_friends', 'min_groups', 'min_feed_items'];

const enc = new TextEncoder();
const dec = new TextDecoder();
const hasSubtle = !!(window.crypto && window.crypto.subtle);

// Храним только в sessionStorage (исчезает при закрытии вкладки, localStorage остаётся чистым)
let users = JSON.parse(sessionStorage.getItem('min_users')) || {};
let posts = Object.values(JSON.parse(sessionStorage.getItem('min_posts')) || []);
let sealedEnvelopes = Object.values(JSON.parse(sessionStorage.getItem('min_pm')) || []);
let friendLinks = Object.values(JSON.parse(sessionStorage.getItem('min_friends')) || []);
let groups = JSON.parse(sessionStorage.getItem('min_groups')) || {};

let currentUser = sessionStorage.getItem('min_current_user') || null;
let sessionPrivateKey = null;

// Звук уведомления
const notificationSound = new Audio('MinNotification.mp3');
function playNotificationSound() {
  try {
    notificationSound.currentTime = 0;
    notificationSound.play().catch(() => {});
  } catch (e) {}
}

// --- СИНХРОНИЗАЦИЯ С FIREBASE ---
async function saveData(key, data) {
  if (!data || (typeof data === 'object' && Object.keys(data).length === 0)) return;

  if (CLOUD_KEYS.includes(key)) {
    const method = (key === 'min_users') ? 'PATCH' : 'PUT';
    const res = await fetch(`${FIREBASE_URL}/${key}.json`, {
      method: method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });

    if (!res.ok) {
      throw new Error('Сервер отклонил запись (возможно, юзернейм уже занят)');
    }
  }

  try {
    sessionStorage.setItem(key, JSON.stringify(data));
  } catch (e) {}
}

const cloudEtags = {};

async function syncFromCloud(forceFull = false) {
  try {
    let changed = false;

    for (let i = 0; i < CLOUD_KEYS.length; i++) {
      const key = CLOUD_KEYS[i];

      // Тяжёлые ветки (ленту, посты и старые сообщения) в фоне не качаем целиком!
      // Берём только последние 20 записей для сообщений, а ленту/посты грузим только при входе (forceFull)
      let url = `${FIREBASE_URL}/${key}.json`;
      if (key === 'min_pm') {
        const lastKey = sessionStorage.getItem('min_pm_last_key');
        if (lastKey) {
          url += `?orderBy="$key"&startAfter="${encodeURIComponent(lastKey)}"`;
        } else {
          url += '?orderBy="$key"&limitToLast=30';
        }
      } else if ((key === 'min_feed_items' || key === 'min_posts') && !forceFull && sessionStorage.getItem(key)) {
        continue;
      }


      const headers = { 'X-Firebase-ETag': 'true' };
      if (!forceFull && cloudEtags[key] && sessionStorage.getItem(key)) {
        headers['If-None-Match'] = cloudEtags[key];
      }

      const res = await fetch(url, { headers });
      if (res.status === 304 || !res.ok) continue;

      const newEtag = res.headers.get('ETag');
      if (newEtag) cloudEtags[key] = newEtag;

      const data = await res.json();
      if (data !== undefined && data !== null) {
        let mergedData = data;

        // Для сообщений аккуратно дописываем новые конверты к уже загруженным, не затирая историю
        if (key === 'min_pm') {
          const keys = Object.keys(data).sort();
          if (keys.length > 0) {
            sessionStorage.setItem('min_pm_last_key', keys[keys.length - 1]);
          }
          const existingMap = JSON.parse(sessionStorage.getItem('min_pm_map') || '{}');
          Object.assign(existingMap, data);
          try { sessionStorage.setItem('min_pm_map', JSON.stringify(existingMap)); } catch (e) {}
          mergedData = Object.values(existingMap);
        }


        const freshStr = JSON.stringify(mergedData);
        if (sessionStorage.getItem(key) !== freshStr) {
          try {
            sessionStorage.setItem(key, freshStr);
          } catch (e) {}
          changed = true;
        }
      }
    }

    if (changed) {
      const oldPmCount = sealedEnvelopes.length;

      users = JSON.parse(sessionStorage.getItem('min_users')) || {};
      posts = Object.values(JSON.parse(sessionStorage.getItem('min_posts')) || []);
      sealedEnvelopes = Object.values(JSON.parse(sessionStorage.getItem('min_pm')) || []);
      friendLinks = Object.values(JSON.parse(sessionStorage.getItem('min_friends')) || []);
      groups = JSON.parse(sessionStorage.getItem('min_groups')) || {};

      if (sealedEnvelopes.length > oldPmCount && currentUser && sessionStorage.getItem('min_priv_jwk')) {
        const newEnvelopes = sealedEnvelopes.slice(oldPmCount);
        const myTags = new Set();

        for (const uname of Object.keys(users)) {
          if (uname === currentUser) continue;
          const ch = await getSharedChannelCrypto(uname);
          if (ch) myTags.add(ch.blindChannelTag);
        }

        const hasIncomingForMe = newEnvelopes.some(env => myTags.has(env.tag));
        if (hasIncomingForMe && !window._justSentPm) {
          playNotificationSound();
        }
      }
    }

    return changed;
  } catch (e) {
    return false;
  }
}


setInterval(async () => {
  if (!currentUser || !sessionStorage.getItem('min_priv_jwk')) return;
  const updated = await syncFromCloud();
  if (updated) {
    if (users[currentUser] && users[currentUser].isBanned && currentUser !== 'min') {
      alert('Ваш аккаунт заблокирован администратором @min.');
      logout();
      return;
    }
    if (typeof window.onCloudSyncUpdate === 'function') {
      window.onCloudSyncUpdate();
    }
  }
}, 3000);


// --- ПРАВА АДМИНИСТРАТОРА (@min) ---
function isAdmin() {
  return currentUser === 'min';
}

if (currentUser && users[currentUser] && users[currentUser].isBanned && currentUser !== 'min') {
  alert('Ваш аккаунт заблокирован администратором @min.');
  sessionStorage.clear();
  window.location.href = 'index.html';
}

async function adminToggleBan(targetUsername) {
  if (!isAdmin() || targetUsername === 'min' || !users[targetUsername]) return;
  users[targetUsername].isBanned = !users[targetUsername].isBanned;
  await saveData('min_users', users);
}

async function adminDeleteUser(targetUsername) {
  if (!isAdmin() || targetUsername === 'min' || !users[targetUsername]) return false;
  if (!confirm(`Точно удалить аккаунт @${targetUsername} и все его записи навсегда?`)) return false;

  delete users[targetUsername];
  posts = posts.filter(p => p.author !== targetUsername && p.wallOwner !== targetUsername);
  friendLinks = friendLinks.filter(f => f.from !== targetUsername && f.to !== targetUsername);

  let feedItems = Object.values(JSON.parse(localStorage.getItem('min_feed_items')) || []);
  feedItems = feedItems.filter(i => i.author !== targetUsername);

  await saveData('min_users', users);
  await saveData('min_posts', posts);
  await saveData('min_friends', friendLinks);
  await saveData('min_feed_items', feedItems);
  return true;
}

// --- ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ БАЙТОВ И BASE64 ---
function bufToB64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function b64ToBuf(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

function fallbackHash(str) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(16, '0');
}

function fallbackXorStream(dataBytes, keyStr) {
  const out = new Uint8Array(dataBytes.length);
  let state = 0;
  for (let i = 0; i < keyStr.length; i++) state = (state * 31 + keyStr.charCodeAt(i)) >>> 0;
  for (let i = 0; i < dataBytes.length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    out[i] = dataBytes[i] ^ ((state >>> 16) & 0xff);
  }
  return out;
}

// --- КРИПТОГРАФИЯ (PBKDF2, ECDH, AES-GCM) ---
async function deriveMasterKey(password, saltB64) {
  if (!hasSubtle) {
    let stretch = password + ':' + saltB64;
    for (let i = 0; i < 5000; i++) stretch = fallbackHash(stretch + i);
    return { aesKey: stretch, authHash: fallbackHash('auth:' + stretch) };
  }
  const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(password), { name: 'PBKDF2' }, false, ['deriveKey', 'deriveBits']);
  const aesKey = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: b64ToBuf(saltB64), iterations: 100000, hash: 'SHA-256' },
    keyMaterial, { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']
  );
  const authBits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: b64ToBuf(saltB64), iterations: 100000, hash: 'SHA-256' },
    keyMaterial, 256
  );
  return { aesKey, authHash: bufToB64(authBits) };
}

async function generateE2EEKeyPair(masterAesKey) {
  if (!hasSubtle) {
    const privSecret = bufToB64(crypto.getRandomValues(new Uint8Array(32)));
    const pubSecret = fallbackHash('pub:' + privSecret);
    const encPriv = bufToB64(fallbackXorStream(enc.encode(privSecret), masterAesKey));
    sessionStorage.setItem('min_priv_jwk', JSON.stringify({ fallbackPriv: privSecret }));
    return { publicJwk: { fallbackPub: pubSecret }, encryptedPrivateKey: { iv: 'fb', data: encPriv } };
  }
  const keyPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey', 'deriveBits']);
  const publicJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const privateJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encryptedPriv = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, masterAesKey, enc.encode(JSON.stringify(privateJwk)));
  sessionStorage.setItem('min_priv_jwk', JSON.stringify(privateJwk));
  return { publicJwk, encryptedPrivateKey: { iv: bufToB64(iv), data: bufToB64(encryptedPriv) } };
}

async function unlockPrivateKey(encryptedPrivObj, masterAesKey) {
  if (!hasSubtle || encryptedPrivObj.iv === 'fb') {
    const decBytes = fallbackXorStream(new Uint8Array(b64ToBuf(encryptedPrivObj.data)), masterAesKey);
    sessionStorage.setItem('min_priv_jwk', JSON.stringify({ fallbackPriv: dec.decode(decBytes) }));
    return;
  }
  const decBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBuf(encryptedPrivObj.iv) }, masterAesKey, b64ToBuf(encryptedPrivObj.data));
  sessionStorage.setItem('min_priv_jwk', dec.decode(decBuf));
}

async function loadSessionPrivateKey() {
  if (sessionPrivateKey) return sessionPrivateKey;
  const rawJwk = sessionStorage.getItem('min_priv_jwk');
  if (!rawJwk) return null;
  const parsed = JSON.parse(rawJwk);
  if (parsed.fallbackPriv) {
    sessionPrivateKey = parsed;
    return sessionPrivateKey;
  }
  sessionPrivateKey = await crypto.subtle.importKey('jwk', parsed, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveKey', 'deriveBits']);
  return sessionPrivateKey;
}

async function getSharedChannelCrypto(peerUsername) {
  const privKey = await loadSessionPrivateKey();
  const peerUser = users[peerUsername];
  if (!privKey || !peerUser || !peerUser.publicJwk) return null;
  if (!hasSubtle || privKey.fallbackPriv || peerUser.publicJwk.fallbackPub) {
          const myPub = privKey.fallbackPriv ? fallbackHash('pub:' + privKey.fallbackPriv) : '';
    const peerPub = peerUser.publicJwk.fallbackPub || '';
    const sharedSecret = fallbackHash('shared:' + [myPub, peerPub].sort().join(':'));
    return { isFallback: true, chatAesKey: sharedSecret, blindChannelTag: fallbackHash('tag:' + sharedSecret) };
  }
  const peerPubKey = await crypto.subtle.importKey('jwk', peerUser.publicJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const sharedBits = await crypto.subtle.deriveBits({ name: 'ECDH', public: peerPubKey }, privKey, 256);
  const chatAesKey = await crypto.subtle.importKey('raw', sharedBits, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  const hashBuf = await crypto.subtle.digest('SHA-256', sharedBits);
  return { isFallback: false, chatAesKey, blindChannelTag: bufToB64(hashBuf).slice(0, 24) };
}

function padPayload(jsonStr) {
  const targetBlock = jsonStr.length > 1024 ? 65536 : 512;
  const padLen = Math.max(0, targetBlock - (jsonStr.length % targetBlock));
  const noise = bufToB64(crypto.getRandomValues(new Uint8Array(Math.ceil(padLen * 0.75)))).slice(0, padLen);
  return JSON.stringify({ p: jsonStr, _pad: noise });
}

// --- ЛИЧНЫЕ СООБЩЕНИЯ И СТАТУС НАБОРА ---
async function encryptAndSealMessage(toUsername, text, imageB64) {
  const channel = await getSharedChannelCrypto(toUsername);
  if (!channel) throw new Error('Ключи не инициализированы');

  const coarseTime = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const padded = padPayload(JSON.stringify({ sender: currentUser, text, image: imageB64, time: coarseTime }));
  const iv = crypto.getRandomValues(new Uint8Array(12));

  let envelope;
  if (channel.isFallback) {
    envelope = {
      tag: channel.blindChannelTag,
      iv: bufToB64(iv),
      blob: bufToB64(fallbackXorStream(enc.encode(padded), channel.chatAesKey + bufToB64(iv)))
    };
  } else {
    const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, channel.chatAesKey, enc.encode(padded));
    envelope = {
      tag: channel.blindChannelTag,
      iv: bufToB64(iv),
      blob: bufToB64(cipherBuf)
    };
  }

  // Добавляем локально сразу для мгновенного отображения
  sealedEnvelopes.push(envelope);
  localStorage.setItem('min_pm', JSON.stringify(sealedEnvelopes));

  window._justSentPm = true;
  setTimeout(() => { window._justSentPm = false; }, 4000);

  // Отправляем в Firebase только ОДИН новый конверт методом POST (занимает доли секунды)
  await fetch(`${FIREBASE_URL}/min_pm.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(envelope)
  });
}


async function decryptDialogWith(peerUsername) {
  const channel = await getSharedChannelCrypto(peerUsername);
  if (!channel) return [];
  const matching = sealedEnvelopes.filter(env => env.tag === channel.blindChannelTag);
  const decryptedList = [];
  for (const env of matching) {
    try {
      let plainStr = '';
      if (channel.isFallback) {
        plainStr = dec.decode(fallbackXorStream(new Uint8Array(b64ToBuf(env.blob)), channel.chatAesKey + env.iv));
      } else {
        const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBuf(env.iv) }, channel.chatAesKey, b64ToBuf(env.blob));
        plainStr = dec.decode(plainBuf);
      }
      decryptedList.push(JSON.parse(JSON.parse(plainStr).p));
    } catch (e) {}
  }
  return decryptedList;
}

async function findActivePeers() {
  const activePeers = [];
  for (const uname of Object.keys(users)) {
    if (uname === currentUser) continue;
    const channel = await getSharedChannelCrypto(uname);
    if (channel && sealedEnvelopes.some(e => e.tag === channel.blindChannelTag)) activePeers.push(uname);
  }
  return activePeers;
}

let lastTypingSentAt = 0;
async function sendTypingSignal(peerUsername) {
  const now = Date.now();
  if (now - lastTypingSentAt < 1500) return;
  lastTypingSentAt = now;
  const channel = await getSharedChannelCrypto(peerUsername);
  if (!channel) return;
  try {
    await fetch(`${FIREBASE_URL}/min_typing/${channel.blindChannelTag}/${currentUser}.json`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(now)
    });
  } catch (e) {}
}

async function clearTypingSignal(peerUsername) {
  const channel = await getSharedChannelCrypto(peerUsername);
  if (!channel) return;
  lastTypingSentAt = 0;
  try {
    await fetch(`${FIREBASE_URL}/min_typing/${channel.blindChannelTag}/${currentUser}.json`, { method: 'DELETE' });
  } catch (e) {}
}

async function checkPeerIsTyping(peerUsername) {
  const channel = await getSharedChannelCrypto(peerUsername);
  if (!channel) return false;
  try {
    const res = await fetch(`${FIREBASE_URL}/min_typing/${channel.blindChannelTag}/${peerUsername}.json?t=${Date.now()}`);
    if (!res.ok) return false;
    const timestamp = await res.json();
    return typeof timestamp === 'number' && (Date.now() - timestamp) < 3500;
  } catch (e) {
    return false;
  }
}

async function saveEncryptedPrivateData(storageKey, dataObj) {
  const rawMaster = sessionStorage.getItem('min_master_raw');
  if (!rawMaster || !hasSubtle) {
    localStorage.setItem(storageKey, JSON.stringify(dataObj));
    return;
  }
  const masterKey = await crypto.subtle.importKey('raw', b64ToBuf(rawMaster), { name: 'AES-GCM' }, false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, masterKey, enc.encode(JSON.stringify(dataObj)));
  localStorage.setItem(storageKey, JSON.stringify({ iv: bufToB64(iv), blob: bufToB64(cipher) }));
}

async function loadEncryptedPrivateData(storageKey, fallbackVal) {
  const stored = JSON.parse(localStorage.getItem(storageKey));
  if (!stored) return fallbackVal;
  if (!stored.iv || !stored.blob) return stored;
  const rawMaster = sessionStorage.getItem('min_master_raw');
  if (!rawMaster || !hasSubtle) return fallbackVal;
  try {
    const masterKey = await crypto.subtle.importKey('raw', b64ToBuf(rawMaster), { name: 'AES-GCM' }, false, ['decrypt']);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBuf(stored.iv) }, masterKey, b64ToBuf(stored.blob));
    return JSON.parse(dec.decode(plain));
  } catch (e) {
    return fallbackVal;
  }
}

// --- НАВИГАЦИЯ, МЕДИА И ССЫЛКИ ---
function requireAuth() {
  if (!currentUser || !users[currentUser] || !sessionStorage.getItem('min_priv_jwk')) {
    window.location.href = 'index.html';
    return false;
  }
  return true;
}

function logout() {
  sessionStorage.clear();
  CLOUD_KEYS.forEach(key => localStorage.removeItem(key));
  window.location.href = 'index.html';
}


function normalizeUsername(raw) {
  return raw.trim().toLowerCase().replace(/^@+/, '');
}

function isValidUsername(uname) {
  return /^[a-z0-9_]{3,20}$/.test(uname);
}

function renderLayout(activePage) {
  const incomingCount = friendLinks.filter(f => f.to === currentUser && f.status === 'pending').length;
  const reqBadge = incomingCount > 0 ? ` <b>(+${incomingCount})</b>` : '';

  const headerLinks = document.getElementById('top-nav-links');
  if (headerLinks && currentUser) {
    headerLinks.innerHTML = `
      <a href="profile.html">моя страница</a>
      <a href="feed.html">лента</a>
      <a href="friends.html">друзья${reqBadge}</a>
      <a href="groups.html">группы</a>
      <a href="messages.html">сообщения 🔒</a>
      <a href="javascript:void(0)" onclick="logout()">выйти (@${escapeHTML(currentUser)})</a>
    `;
  }

  const leftMenu = document.getElementById('left-menu');
  if (leftMenu && currentUser) {
    leftMenu.innerHTML = `
      <ul>
        <li class="${activePage === 'profile' ? 'active' : ''}"><a href="profile.html">Моя Страница</a></li>
        <li class="${activePage === 'feed' ? 'active' : ''}"><a href="feed.html">Лента</a></li>
        <li class="${activePage === 'friends' ? 'active' : ''}"><a href="friends.html">Мои Друзья${reqBadge}</a></li>
        <li class="${activePage === 'groups' ? 'active' : ''}"><a href="groups.html">Мои Группы</a></li>
        <li class="${activePage === 'people' ? 'active' : ''}"><a href="people.html">Люди и поиск</a></li>
        <li class="${activePage === 'messages' ? 'active' : ''}"><a href="messages.html">Мои Сообщения 🔒</a></li>
        <li class="${activePage === 'edit' ? 'active' : ''}"><a href="edit.html">Редактировать</a></li>
        <li class="${activePage === 'settings' ? 'active' : ''}"><a href="settings.html">Настройки</a></li>
        <li class="${activePage === 'rules' ? 'active' : ''}"><a href="rules.html">Правила и защита</a></li>
        <div class="menu-divider"></div>
        <li><a href="javascript:void(0)" onclick="logout()">Выйти</a></li>
      </ul>
    `;
  }

  if (typeof applyAppSettings === 'function') {
    applyAppSettings();
  }
}

function getAvatarHTML(username, isLarge = false) {
  const u = users[username];
  if (!u) return '?';
  if (u.avatar) return `<img src="${u.avatar}" alt="${escapeHTML(username)}">`;
  const letter = (u.fullName || username)[0].toUpperCase();
  return isLarge
    ? `${escapeHTML(letter)}<small style="font-size:10px;font-weight:normal;color:#666;margin-top:4px;">нет фото</small>`
    : escapeHTML(letter);
}

function processImage(fileInput, maxW, callback) {
  const file = fileInput.files[0];
  if (!file) return callback(null);

  if (file.type === 'image/gif') {
    const reader = new FileReader();
    reader.onload = e => callback(e.target.result);
    reader.readAsDataURL(file);
    return;
  }

  const reader = new FileReader();
  reader.onload = function(e) {
    const img = new Image();
    img.onload = function() {
      const canvas = document.createElement('canvas');
      const scale = maxW / img.width;
      canvas.width = img.width > maxW ? maxW : img.width;
      canvas.height = img.width > maxW ? img.height * scale : img.height;
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      callback(canvas.toDataURL('image/jpeg', 0.75));
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

function escapeHTML(str) {
  if (!str) return '';
  return String(str).replace(/[&<>'"]/g, tag => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
  }[tag]));
}
function formatTextWithLinks(str) {
  const escaped = escapeHTML(str);
  return escaped.replace(
    /(https?:\/\/[^\s<]+)/g,
    '<a href="$1" target="_blank" rel="noopener noreferrer" class="chat-auto-link">$1</a>'
  );
}

// === НАСТРОЙКИ, ТЕМЫ, АВТОВЫХОД И ПЕРЕВОДЧИК ===
var appSettings = JSON.parse(localStorage.getItem('min_settings')) || {
  theme: 'classic',
  lang: 'ru',
  hideOnline: false,
  autoLogoutMin: 0
};

var DICT_EN = {
  'Моя Страница': 'My Profile', 'моя страница': 'my profile',
  'Лента': 'News Feed', 'лента': 'feed',
  'Мои Друзья': 'My Friends', 'друзья': 'friends',
  'Мои Группы': 'My Groups', 'группы': 'groups',
  'Люди и поиск': 'People & Search', 'люди': 'people',
  'Мои Сообщения': 'My Messages', 'сообщения': 'messages',
  'Редактировать': 'Edit Profile',
  'Правила и защита': 'Rules & Security', 'правила и безопасность': 'rules & security',
  'Настройки': 'Settings',
  'Выйти': 'Log Out', 'выйти': 'log out',
  'на главную': 'home',
  'Вход и регистрация': 'Login & Sign Up',
  'минималистичная сеть': 'minimalist network',
  'Вход в min': 'Sign in to min',
  'Юзернейм (@username):': 'Username (@username):',
  'Пароль:': 'Password:',
  'Войти': 'Log In',
  'Регистрация нового аккаунта': 'Create New Account',
  'Имя и Фамилия:': 'Full Name:',
  'Занять юзернейм и зарегистрироваться': 'Claim username & Sign Up',
  'Пользователь': 'User',
  'Юзернейм:': 'Username:',
  'День рождения:': 'Birthday:',
  'Родной город:': 'Hometown:',
  'О себе:': 'About me:',
  'Не указан': 'Not specified',
  'Информация не заполнена': 'No information provided',
  'Редактировать страницу': 'Edit Page',
  'Написать сообщение': 'Send Message',
  'Добавить в друзья': 'Add Friend',
  'У Вас в друзьях': 'In your friends',
  'Заявка отправлена': 'Request sent',
  'Принять в друзья': 'Accept Request',
  'Стена': 'Wall',
  'Написать на стене...': 'Write on the wall...',
  'Прикрепить фотографию': 'Attach photo',
  'Отправить': 'Send',
  'На стене пока нет записей.': 'No posts on the wall yet.',
  'удалить': 'delete',
  'отменить': 'cancel',
  'Репост от': 'Reposted from',
  'Поделиться': 'Share',
  'Лента новостей': 'News Feed',
  'Умная лента min': 'min Smart Feed',
  'Рекомендации (Для Вас)': 'For You (Recommended)',
  'Свежее': 'Recent',
  'сбросить интересы': 'reset interests',
  'Поделитесь приколом, историей или вопросом...': 'Share a joke, story, or question...',
  'Фото / GIF': 'Photo / GIF',
  'Прикрепить опрос': 'Attach Poll',
  'Убрать опрос': 'Remove Poll',
  'Опубликовать': 'Publish',
  'Написать комментарий...': 'Write a comment...',
  'Найти новых друзей »': 'Find new friends »',
  'Все друзья': 'All Friends',
  'Заявки в друзья': 'Friend Requests',
  'убрать из друзей': 'unfriend',
  'Новых заявок в друзья нет.': 'No new friend requests.',
  'У Вас пока нет друзей. Перейдите в раздел ': 'You have no friends yet. Go to ',
  '«Люди и поиск»': '"People & Search"',
  ', чтобы добавить знакомых.': ' to add people.',
  'Сообщества': 'Communities',
  'Создать группу': 'Create Group',
  'Люди в сети min': 'People on min',
  'Открыть страницу': 'Open Profile',
  'Это Вы': 'This is You',
  'Забанить': 'Ban User',
  'Разбанить': 'Unban User',
  'удалить аккаунт': 'delete account',
  'Мои Настройки': 'My Settings',
  'Локальная конфигурация': 'Local Configuration',
  'Общие (Тема и Язык)': 'General (Theme & Language)',
  'Приватность и Данные': 'Privacy & Data',
  'Тема оформления:': 'Color Theme:',
  'Классическая синяя (ВК 2010)': 'Classic Blue (VK 2010)',
  'Оливковая ретро (2007)': 'Olive Retro (2007)',
  'Винно-бордовая (Рубин)': 'Wine Ruby Theme',
  'Язык интерфейса:': 'Interface Language:',
  'Сохранить настройки': 'Save Settings',
  'Автовыход при бездействии:': 'Auto-logout on inactivity:',
  'Никогда': 'Never',
  'Через 5 минут': 'After 5 minutes',
  'Через 15 минут': 'After 15 minutes',
  'Через 30 минут': 'After 30 minutes',
  'Скрывать статус «Online» на странице': 'Hide "Online" badge on profile',
  'Сохранить параметры': 'Save Parameters',
  'Стереть все данные и выйти': 'Wipe All Data & Exit'
};

var SORTED_DICT = Object.entries(DICT_EN).sort((a, b) => b[0].length - a[0].length);

function translateText(str) {
  if (!str || appSettings.lang !== 'en') return str;
  let res = str;
  for (let i = 0; i < SORTED_DICT.length; i++) {
    const ru = SORTED_DICT[i][0];
    const en = SORTED_DICT[i][1];
    const escaped = ru.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(?<![а-яёА-ЯЁ])${escaped}(?![а-яёА-ЯЁ])`, 'g');
    res = res.replace(regex, en);
  }
  return res;
}

function runTranslator(root) {
  if (appSettings.lang !== 'en' || !root) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false);
  let node;
  while ((node = walker.nextNode())) {
    if (node.parentElement && ['SCRIPT', 'STYLE', 'TEXTAREA'].includes(node.parentElement.tagName)) continue;
    const tr = translateText(node.nodeValue);
    if (tr !== node.nodeValue) node.nodeValue = tr;
  }
  if (root.querySelectorAll) {
    root.querySelectorAll('[placeholder], [title]').forEach(el => {
      if (el.placeholder) el.placeholder = translateText(el.placeholder);
      if (el.title) el.title = translateText(el.title);
    });
  }
}

var minDomObserver = null;

function applyAppSettings() {
  appSettings = JSON.parse(localStorage.getItem('min_settings')) || {
    theme: 'classic',
    lang: 'ru',
    hideOnline: false,
    autoLogoutMin: 0
  };

  document.body.classList.remove('theme-olive', 'theme-ruby');
  if (appSettings.theme === 'olive') document.body.classList.add('theme-olive');
  if (appSettings.theme === 'ruby') document.body.classList.add('theme-ruby');

  if (appSettings.hideOnline) {
    document.querySelectorAll('.online-badge, .profile-name span:last-child').forEach(el => {
      if (el.textContent.trim() === 'Online') el.style.display = 'none';
    });
  }

  if (appSettings.lang === 'en') {
    runTranslator(document.body);
    if (!minDomObserver) {
      minDomObserver = new MutationObserver((mutations) => {
        mutations.forEach(m => {
          m.addedNodes.forEach(n => {
            if (n.nodeType === 1) runTranslator(n);
          });
        });
      });
      minDomObserver.observe(document.body, { childList: true, subtree: true });
    }
  }
}

if (currentUser && appSettings && appSettings.autoLogoutMin > 0) {
  let idleTimer;
  const resetIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      alert(appSettings.lang === 'en' ? 'Session locked due to inactivity.' : 'Сессия завершена по таймеру безопасности.');
      logout();
    }, appSettings.autoLogoutMin * 60 * 1000);
  };
  ['mousemove', 'keydown', 'click'].forEach(evt => document.addEventListener(evt, resetIdle));
  resetIdle();
}

window.addEventListener('DOMContentLoaded', async () => {
  applyAppSettings();
  const updated = await syncFromCloud();
  if (updated && typeof window.onCloudSyncUpdate === 'function') {
    window.onCloudSyncUpdate();
  }
});







