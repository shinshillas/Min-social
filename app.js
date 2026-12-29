// === ОБЛАЧНАЯ БАЗА FIREBASE ДЛЯ MIN ===
const FIREBASE_HOST = 'min-social-be38c-default-rtdb.europe-west1';
const FIREBASE_URL = 'https://' + FIREBASE_HOST + '.firebasedatabase.app';
const CLOUD_KEYS = ['min_users', 'min_posts', 'min_pm', 'min_friends', 'min_groups', 'min_feed_items'];

const enc = new TextEncoder();
const dec = new TextDecoder();
const hasSubtle = !!(window.crypto && window.crypto.subtle);

let users = JSON.parse(localStorage.getItem('min_users')) || {};
let posts = JSON.parse(localStorage.getItem('min_posts')) || [];
let sealedEnvelopes = JSON.parse(localStorage.getItem('min_pm')) || [];
let friendLinks = JSON.parse(localStorage.getItem('min_friends')) || [];
let groups = JSON.parse(localStorage.getItem('min_groups')) || {};

let currentUser = sessionStorage.getItem('min_current_user') || null;
let sessionPrivateKey = null;

// Запись в localStorage + мгновенная отправка в облако Firebase
async function saveData(key, data) {
    try {
        localStorage.setItem(key, JSON.stringify(data));
    } catch (e) {
        alert('Локальный кэш переполнен!');
    }

    if (CLOUD_KEYS.includes(key)) {
        try {
            await fetch(`${FIREBASE_URL}/${key}.json`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });
        } catch (err) {
            console.warn('Ошибка синхронизации с Firebase:', err);
        }
    }
}

// Скачивание актуальной базы из Firebase
async function syncFromCloud() {
    try {
        const res = await fetch(`${FIREBASE_URL}/.json?t=${Date.now()}`);
        if (!res.ok) return false;
        const cloudData = await res.json();
        if (!cloudData) return false;

        let changed = false;
        for (let i = 0; i < CLOUD_KEYS.length; i++) {
            const key = CLOUD_KEYS[i];
            if (cloudData[key] !== undefined && cloudData[key] !== null) {
                const freshStr = JSON.stringify(cloudData[key]);
                if (localStorage.getItem(key) !== freshStr) {
                    localStorage.setItem(key, freshStr);
                    changed = true;
                }
            }
        }

        if (changed) {
            users = JSON.parse(localStorage.getItem('min_users')) || {};
            posts = JSON.parse(localStorage.getItem('min_posts')) || [];
            sealedEnvelopes = JSON.parse(localStorage.getItem('min_pm')) || [];
            friendLinks = JSON.parse(localStorage.getItem('min_friends')) || [];
            groups = JSON.parse(localStorage.getItem('min_groups')) || {};
        }
        return changed;
    } catch (e) {
        return false;
    }
}

// Автоматическая фоновая синхронизация каждые 3 секунды
setInterval(async () => {
    const updated = await syncFromCloud();
    if (updated) {
        if (currentUser && users[currentUser] && users[currentUser].isBanned && currentUser !== 'min') {
            alert('Ваш аккаунт заблокирован администратором @min.');
            sessionStorage.clear();
            window.location.href = 'index.html';
            return;
        }
        if (typeof window.onCloudSyncUpdate === 'function') {
            window.onCloudSyncUpdate();
        }
    }
}, 3000);

window.addEventListener('DOMContentLoaded', async () => {
    const updated = await syncFromCloud();
    if (updated && typeof window.onCloudSyncUpdate === 'function') {
        window.onCloudSyncUpdate();
    }
});


// --- ПРАВА АДМИНИСТРАТОРА (@min) И БЛОКИРОВКА ---
function isAdmin() {
    return currentUser === 'min';
}

if (currentUser && users[currentUser] && users[currentUser].isBanned && currentUser !== 'min') {
    alert('Ваш аккаунт заблокирован администратором @min.');
    sessionStorage.clear();
    window.location.href = 'index.html';
}

function adminToggleBan(targetUsername) {
    if (!isAdmin() || targetUsername === 'min' || !users[targetUsername]) return;
    users[targetUsername].isBanned = !users[targetUsername].isBanned;
    saveData('min_users', users);
}

function adminDeleteUser(targetUsername) {
    if (!isAdmin() || targetUsername === 'min' || !users[targetUsername]) return false;
    if (!confirm(`Точно удалить аккаунт @${targetUsername} и все его записи навсегда?`)) return false;

    delete users[targetUsername];
    posts = posts.filter(p => p.author !== targetUsername && p.wallOwner !== targetUsername);
    friendLinks = friendLinks.filter(f => f.from !== targetUsername && f.to !== targetUsername);

    let feedItems = JSON.parse(localStorage.getItem('min_feed_items')) || [];
    feedItems = feedItems.filter(i => i.author !== targetUsername);

    saveData('min_users', users);
    saveData('min_posts', posts);
    saveData('min_friends', friendLinks);
    saveData('min_feed_items', feedItems);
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

// --- 1. ПРОИЗВОДНЫЙ КЛЮЧ ИЗ ПАРОЛЯ (PBKDF2) ---
async function deriveMasterKey(password, saltB64) {
    if (!hasSubtle) {
        let stretch = password + ':' + saltB64;
        for (let i = 0; i < 5000; i++) stretch = fallbackHash(stretch + i);
        return { aesKey: stretch, authHash: fallbackHash('auth:' + stretch) };
    }

    const keyMaterial = await crypto.subtle.importKey(
        'raw', enc.encode(password), { name: 'PBKDF2' }, false, ['deriveKey', 'deriveBits']
    );
    const aesKey = await crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt: b64ToBuf(saltB64), iterations: 100000, hash: 'SHA-256' },
        keyMaterial,
        { name: 'AES-GCM', length: 256 },
        true,
        ['encrypt', 'decrypt']
    );
    const authBits = await crypto.subtle.deriveBits(
        { name: 'PBKDF2', salt: b64ToBuf(saltB64), iterations: 100000, hash: 'SHA-256' },
        keyMaterial,
        256
    );
    return { aesKey, authHash: bufToB64(authBits) };
}

// --- 2. ГЕНЕРАЦИЯ И РАЗБЛОКИРОВКА КЛЮЧЕЙ E2EE ---
async function generateE2EEKeyPair(masterAesKey) {
    if (!hasSubtle) {
        const privSecret = bufToB64(crypto.getRandomValues(new Uint8Array(32)));
        const pubSecret = fallbackHash('pub:' + privSecret);
        const encPriv = bufToB64(fallbackXorStream(enc.encode(privSecret), masterAesKey));
        sessionStorage.setItem('min_priv_jwk', JSON.stringify({ fallbackPriv: privSecret }));
        return {
            publicJwk: { fallbackPub: pubSecret },
            encryptedPrivateKey: { iv: 'fb', data: encPriv }
        };
    }

    const keyPair = await crypto.subtle.generateKey(
        { name: 'ECDH', namedCurve: 'P-256' },
        true,
        ['deriveKey', 'deriveBits']
    );
    const publicJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
    const privateJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);

    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encryptedPriv = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv },
        masterAesKey,
        enc.encode(JSON.stringify(privateJwk))
    );

    sessionStorage.setItem('min_priv_jwk', JSON.stringify(privateJwk));
    return {
        publicJwk,
        encryptedPrivateKey: { iv: bufToB64(iv), data: bufToB64(encryptedPriv) }
    };
}

async function unlockPrivateKey(encryptedPrivObj, masterAesKey) {
    if (!hasSubtle || encryptedPrivObj.iv === 'fb') {
        const decBytes = fallbackXorStream(new Uint8Array(b64ToBuf(encryptedPrivObj.data)), masterAesKey);
        const privSecret = dec.decode(decBytes);
        sessionStorage.setItem('min_priv_jwk', JSON.stringify({ fallbackPriv: privSecret }));
        return;
    }

    const decBuf = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: b64ToBuf(encryptedPrivObj.iv) },
        masterAesKey,
        b64ToBuf(encryptedPrivObj.data)
    );
    const privateJwk = JSON.parse(dec.decode(decBuf));
    sessionStorage.setItem('min_priv_jwk', JSON.stringify(privateJwk));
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

    sessionPrivateKey = await crypto.subtle.importKey(
        'jwk', parsed, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveKey', 'deriveBits']
    );
    return sessionPrivateKey;
}

// --- 3. ОБЩИЙ СЕКРЕТ И ЗАЩИТА ОТ АНАЛИЗА СОЦИАЛЬНЫХ ГРАФОВ ---
async function getSharedChannelCrypto(peerUsername) {
    const privKey = await loadSessionPrivateKey();
    const peerUser = users[peerUsername];
    if (!privKey || !peerUser || !peerUser.publicJwk) return null;

    if (!hasSubtle || privKey.fallbackPriv || peerUser.publicJwk.fallbackPub) {
        const myPub = privKey.fallbackPriv ? fallbackHash('pub:' + privKey.fallbackPriv) : '';
        const peerPub = peerUser.publicJwk.fallbackPub || '';
        const pairKey = [myPub, peerPub].sort().join(':');
        const sharedSecret = fallbackHash('shared:' + pairKey);
        return {
            isFallback: true,
            chatAesKey: sharedSecret,
            blindChannelTag: fallbackHash('tag:' + sharedSecret)
        };
    }

    const peerPubKey = await crypto.subtle.importKey(
        'jwk', peerUser.publicJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, []
    );
    const sharedBits = await crypto.subtle.deriveBits(
        { name: 'ECDH', public: peerPubKey },
        privKey,
        256
    );
    const chatAesKey = await crypto.subtle.importKey(
        'raw', sharedBits, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']
    );
    const hashBuf = await crypto.subtle.digest('SHA-256', sharedBits);
    const blindChannelTag = bufToB64(hashBuf).slice(0, 24);

    return { isFallback: false, chatAesKey, blindChannelTag };
}

function padPayload(jsonStr) {
    const targetBlock = jsonStr.length > 1024 ? 65536 : 512;
    const padLen = Math.max(0, targetBlock - (jsonStr.length % targetBlock));
    const noise = bufToB64(crypto.getRandomValues(new Uint8Array(Math.ceil(padLen * 0.75)))).slice(0, padLen);
    return JSON.stringify({ p: jsonStr, _pad: noise });
}

// --- 4. ШИФРОВАНИЕ И ОТПРАВКА (SEALED SENDER) ---
async function encryptAndSealMessage(toUsername, text, imageB64) {
    const channel = await getSharedChannelCrypto(toUsername);
    if (!channel) throw new Error('Ключи шифрования не инициализированы');

    const coarseTime = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    const innerPayload = JSON.stringify({
        sender: currentUser,
        text: text,
        image: imageB64,
        time: coarseTime
    });

    const padded = padPayload(innerPayload);
    const iv = crypto.getRandomValues(new Uint8Array(12));

    if (channel.isFallback) {
        const cipherBytes = fallbackXorStream(enc.encode(padded), channel.chatAesKey + bufToB64(iv));
        sealedEnvelopes.push({
            tag: channel.blindChannelTag,
            iv: bufToB64(iv),
            blob: bufToB64(cipherBytes)
        });
    } else {
        const cipherBuf = await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv },
            channel.chatAesKey,
            enc.encode(padded)
        );
        sealedEnvelopes.push({
            tag: channel.blindChannelTag,
            iv: bufToB64(iv),
            blob: bufToB64(cipherBuf)
        });
    }
  window._justSentPm = true;
  setTimeout(() => { window._justSentPm = false; }, 4000);

  saveData('min_pm', sealedEnvelopes);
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
                const plainBytes = fallbackXorStream(new Uint8Array(b64ToBuf(env.blob)), channel.chatAesKey + env.iv);
                plainStr = dec.decode(plainBytes);
            } else {
                const plainBuf = await crypto.subtle.decrypt(
                    { name: 'AES-GCM', iv: b64ToBuf(env.iv) },
                    channel.chatAesKey,
                    b64ToBuf(env.blob)
                );
                plainStr = dec.decode(plainBuf);
            }
            const wrapper = JSON.parse(plainStr);
            decryptedList.push(JSON.parse(wrapper.p));
        } catch (e) { }
    }
    return decryptedList;
}

async function findActivePeers() {
    const activePeers = [];
    for (const uname of Object.keys(users)) {
        if (uname === currentUser) continue;
        const channel = await getSharedChannelCrypto(uname);
        if (channel && sealedEnvelopes.some(e => e.tag === channel.blindChannelTag)) {
            activePeers.push(uname);
        }
    }
    return activePeers;
}
// === СТАТУС "ПЕЧАТАЕТ..." В РЕАЛЬНОМ ВРЕМЕНИ (ЧЕРЕЗ FIREBASE) ===
let lastTypingSentAt = 0;

async function sendTypingSignal(peerUsername) {
  const now = Date.now();
  // Отправляем сигнал не чаще одного раза в 1.5 секунды, чтобы не спамить запросами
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
    await fetch(`${FIREBASE_URL}/min_typing/${channel.blindChannelTag}/${currentUser}.json`, {
      method: 'DELETE'
    });
  } catch (e) {}
}

async function checkPeerIsTyping(peerUsername) {
  const channel = await getSharedChannelCrypto(peerUsername);
  if (!channel) return false;
  try {
    const res = await fetch(`${FIREBASE_URL}/min_typing/${channel.blindChannelTag}/${peerUsername}.json?t=${Date.now()}`);
    if (!res.ok) return false;
    const timestamp = await res.json();
    // Считаем, что человек печатает, если последний сигнал был не позже 3.5 секунд назад
    return typeof timestamp === 'number' && (Date.now() - timestamp) < 3500;
  } catch (e) {
    return false;
  }
}


async function saveEncryptedPrivateData(storageKey, dataObj) {
    const rawMaster = sessionStorage.getItem('min_master_raw');
    if (!rawMaster || !hasSubtle) {
        saveData(storageKey, dataObj);
        return;
    }
    const masterKey = await crypto.subtle.importKey(
        'raw', b64ToBuf(rawMaster), { name: 'AES-GCM' }, false, ['encrypt']
    );
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv },
        masterKey,
        enc.encode(JSON.stringify(dataObj))
    );
    saveData(storageKey, { iv: bufToB64(iv), blob: bufToB64(cipher) });
}

async function loadEncryptedPrivateData(storageKey, fallbackVal) {
    const stored = JSON.parse(localStorage.getItem(storageKey));
    if (!stored) return fallbackVal;
    if (!stored.iv || !stored.blob) return stored;

    const rawMaster = sessionStorage.getItem('min_master_raw');
    if (!rawMaster || !hasSubtle) return fallbackVal;

    try {
        const masterKey = await crypto.subtle.importKey(
            'raw', b64ToBuf(rawMaster), { name: 'AES-GCM' }, false, ['decrypt']
        );
        const plain = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: b64ToBuf(stored.iv) },
            masterKey,
            b64ToBuf(stored.blob)
        );
        return JSON.parse(dec.decode(plain));
    } catch (e) {
        return fallbackVal;
    }
}

// --- 5. НАВИГАЦИЯ И ИНТЕРФЕЙС ---
function requireAuth() {
    if (!currentUser || !users[currentUser] || !sessionStorage.getItem('min_priv_jwk')) {
        window.location.href = 'index.html';
        return false;
    }
    return true;
}

function logout() {
    sessionStorage.clear();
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

  // Если загружен GIF — сохраняем как есть, чтобы работала анимация
  if (file.type === 'image/gif') {
    const reader = new FileReader();
    reader.onload = (e) => callback(e.target.result);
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

      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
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

// Безопасное форматирование текста: экранирует HTML и делает ссылки синими кликабельными
function formatTextWithLinks(str) {
  const escaped = escapeHTML(str);
  return escaped.replace(
    /(https?:\/\/[^\s<]+)/g,
    '<a href="$1" target="_blank" rel="noopener noreferrer" class="chat-auto-link">$1</a>'
  );
}





// === ЕДИНЫЙ МОДУЛЬ НАСТРОЕК, ТЕМ И АВТОПЕРЕВОДА ===
var appSettings = JSON.parse(localStorage.getItem('min_settings')) || {
    theme: 'classic',
    lang: 'ru',
    hideOnline: false,
    autoLogoutMin: 0
};

var DICT_EN = {
    // Навигация и шапка
    'Моя Страница': 'My Profile', 'моя страница': 'my profile',
    'У Вас пока нет друзей. Перейдите в раздел ': 'You have no friends yet. Go to ',
    '«Люди и поиск»': '"People & Search"',
    ', чтобы добавить знакомых.': ' to add people.',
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

    // Вход и регистрация (index.html)
    'минималистичная сеть': 'minimalist network',
    'Вход в min': 'Sign in to min',
    'Юзернейм (@username):': 'Username (@username):',
    'Пароль:': 'Password:',
    'Войти': 'Log In',
    'Регистрация нового аккаунта': 'Create New Account',
    '— сеть для быстрого общения. Выберите себе уникальный юзернейм, по которому Вас смогут найти другие люди.': '— a network for fast communication. Choose a unique username so others can find you.',
    'Придумайте уникальный': 'Choose a unique',
    '(латиница, цифры, _):': '(latin letters, numbers, _):',
    'Имя и Фамилия:': 'Full Name:',
    'Минимум 4 символа': 'At least 4 characters',
    'Занять юзернейм и зарегистрироваться': 'Claim username & Sign Up',
    'Неверный юзернейм или пароль.': 'Invalid username or password.',
    'Аккаунт заблокирован администратором @min.': 'Account banned by administrator @min.',

    // Профиль, стена и репосты (profile.html)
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

    // Редактирование и смена пароля (edit.html)
    'Редактирование моей страницы': 'Edit My Profile',
    'вернуться к странице »': 'back to profile »',
    'Основная информация и юзернейм': 'Basic Info & Username',
    'Статус (под именем):': 'Status (below name):',
    'Фотография профиля (Аватар)': 'Profile Photo (Avatar)',
    'Выбрать файл': 'Choose File',
    'Удалить фото': 'Remove Photo',
    'Сохранить изменения': 'Save Changes',
    'Изменения сохранены!': 'Changes saved!',
    'Изменение пароля (с перешифровкой ключей)': 'Change Password (Re-encrypt E2EE Keys)',
    'Текущий пароль:': 'Current password:',
    'Новый пароль (минимум 4 символа):': 'New password (at least 4 chars):',
    'Повторите новый пароль:': 'Confirm new password:',
    'Изменить пароль': 'Change Password',
    'Пароль успешно изменён, ключи E2EE перешифрованы!': 'Password changed & E2EE keys re-encrypted!',

    // Лента, опросы и комментарии (feed.html)
    'Лента новостей': 'News Feed',
    'Умная лента min': 'min Smart Feed',
    'Рекомендации (Для Вас)': 'For You (Recommended)',
    'Свежее': 'Recent',
    'сбросить интересы': 'reset interests',
    'Поделитесь приколом, историей или вопросом...': 'Share a joke, story, or question...',
    'Фото / GIF': 'Photo / GIF',
    'Прикрепить опрос': 'Attach Poll',
    'Убрать опрос': 'Remove Poll',
    'Новый опрос:': 'New Poll:',
    'Вопрос опроса': 'Poll question',
    'Вариант 1': 'Option 1',
    'Вариант 2': 'Option 2',
    'Вариант 3 (необязательно)': 'Option 3 (optional)',
    'Вариант 4 (необязательно)': 'Option 4 (optional)',
    'Опубликовать': 'Publish',
    'В ленте пока пусто. Опубликуйте первый прикол, картинку, GIF или опрос!': 'The feed is empty. Post the first joke, image, GIF, or poll!',
    'рекомендовано для вас': 'recommended for you',
    'запись со стены »': 'wall post »',
    'Опрос:': 'Poll:',
    'Проголосовало:': 'Total votes:',
    'Написать комментарий...': 'Write a comment...',
    'Свернуть комментарии': 'Collapse comments',
    'Показать все комментарии': 'Show all comments',

    // Друзья, Группы, Люди и Админка (friends.html, groups.html, people.html)
    'Найти новых друзей »': 'Find new friends »',
    'Все друзья': 'All Friends',
    'Заявки в друзья': 'Friend Requests',
    'убрать из друзей': 'unfriend',
    'хочет добавить Вас в друзья': 'wants to add you as a friend',
    'Принять заявку': 'Accept',
    'отклонить': 'decline',
    'Новых заявок в друзья нет.': 'No new friend requests.',
    'У Вас пока нет друзей. Перейдите в раздел «': 'You have no friends yet. Go to "',
    '», чтобы добавить знакомых.': '" to find and add people.',
    'Сообщества': 'Communities',
    'Создать группу': 'Create Group',
    'Создание нового сообщества': 'Create New Community',
    'Название группы (например: Мемы 2010)': 'Group name (e.g., Memes 2010)',
    'Описание сообщества...': 'Community description...',
    'Создать сообщество': 'Create Community',
    'Отмена': 'Cancel',
    'Групп пока нет. Создайте первое сообщество!': 'No groups yet. Create the first community!',
    'Участников:': 'Members:',
    'Открыть группу': 'Open Group',
    'Вступить': 'Join',
    'Выйти из группы': 'Leave Group',
    'ко всем группам': 'back to all groups',
    'Открытая группа': 'Public Group',
    'Описание:': 'Description:',
    'Создатель:': 'Creator:',
    'Стена группы': 'Group Wall',
    'Написать на стене сообщества...': 'Post to community wall...',
    'Прикрепить фото': 'Attach photo',
    'Вступите в группу, чтобы публиковать записи на стене.': 'Join the group to post on its wall.',
    'На стене группы пока нет записей.': 'No posts on the group wall yet.',
    'Люди в сети min': 'People on min',
    'Введите имя, @username или город для поиска...': 'Search by name, @username, or city...',
    'По Вашему запросу никого не найдено.': 'No users found matching your query.',
    'Город:': 'City:',
    'Открыть страницу': 'Open Profile',
    'Это Вы': 'This is You',
    'ЗАБАНЕН': 'BANNED',
    'Забанить': 'Ban User',
    'Разбанить': 'Unban User',
    'удалить аккаунт': 'delete account',
    'Найдено:': 'Found:',
    'человек': 'people',

    // Сообщения (messages.html)
    'Найти собеседника »': 'Find someone to chat »',
    'Выберите собеседника слева, чтобы открыть защищённый чат.': 'Select a contact on the left to open an encrypted chat.',
    'Введите Ваше сообщение...': 'Type your message...',
    'Прикрепить': 'Attach',
    'убрать': 'remove',
    'Сквозной E2EE-чат с': 'End-to-End Encrypted chat with',
    'Диалогов пока нет.': 'No dialogs yet.',
    'Других пользователей пока нет. Зарегистрируйте второй аккаунт для теста!': 'No other users yet. Register a second account to test!',
    'Ключи согласованы. Напишите первое зашифрованное сообщение для': 'Keys exchanged. Send your first encrypted message to',

    // Настройки и Правила (settings.html, rules.html)
    'Мои Настройки': 'My Settings',
    'Локальная конфигурация': 'Local Configuration',
    'Общие (Тема и Язык)': 'General (Theme & Language)',
    'Приватность и Данные': 'Privacy & Data',
    'Внешний вид и локализация': 'Appearance & Localization',
    'Тема оформления:': 'Color Theme:',
    'Классическая синяя (ВК 2010)': 'Classic Blue (VK 2010)',
    'Оливковая ретро (2007)': 'Olive Retro (2007)',
    'Винно-бордовая (Рубин)': 'Wine Ruby Theme',
    'Язык интерфейса:': 'Interface Language:',
    'Сохранить настройки': 'Save Settings',
    'Сохранено!': 'Saved!',
    'Безопасность сессии': 'Session Security',
    'Автовыход при бездействии:': 'Auto-logout on inactivity:',
    'Никогда': 'Never',
    'Через 5 минут': 'After 5 minutes',
    'Через 15 минут': 'After 15 minutes',
    'Через 30 минут': 'After 30 minutes',
    'Скрывать статус «Online» на странице': 'Hide "Online" badge on profile',
    'Сохранить параметры': 'Save Parameters',
    'Экстренное удаление следов (Panic Button)': 'Emergency Wipe (Panic Button)',
    'Эта кнопка безвозвратно сотрёт все локальные базы данных (аккаунты, ключи шифрования, переписки, посты, настройки) и кэш браузера для этого сайта.': 'This button will permanently wipe all local databases (accounts, encryption keys, messages, posts, settings) and browser cache for this site.',
    'Стереть все данные и выйти': 'Wipe All Data & Exit',
    'Правила и безопасность сети min': 'min Rules & Security',
    'Безопасность и шифрование': 'Security & Encryption',
    'Правила сообщества': 'Community Rules',
    'Редакция 2026 г.': '2026 Edition',
    'Аппаратное шифрование активно (Web Crypto API)': 'Hardware encryption active (Web Crypto API)',
    'Работает резервный программный шифр (режим локального файла)': 'Fallback software cipher active (local file mode)'
};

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
        const entries = Object.entries(DICT_EN).sort((a, b) => b[0].length - a[0].length);
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null, false);
        let node;
        while ((node = walker.nextNode())) {
            if (node.parentElement && ['SCRIPT', 'STYLE', 'TEXTAREA'].includes(node.parentElement.tagName)) continue;
            let txt = node.nodeValue;
            for (const [ru, en] of entries) {
                if (txt.includes(ru)) txt = txt.split(ru).join(en);
            }
            if (txt !== node.nodeValue) node.nodeValue = txt;
        }
        document.querySelectorAll('[placeholder]').forEach(el => {
            for (const [ru, en] of entries) {
                if (el.placeholder.includes(ru)) el.placeholder = el.placeholder.split(ru).join(en);
            }
        });
    }
}

if (typeof currentUser !== 'undefined' && currentUser && appSettings && appSettings.autoLogoutMin > 0) {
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

async function syncFromCloud() {
  try {
    let changed = false;

    for (let i = 0; i < CLOUD_KEYS.length; i++) {
      const key = CLOUD_KEYS[i];
      const res = await fetch(`${FIREBASE_URL}/${key}.json?t=${Date.now()}`);
      if (!res.ok) continue;

      const data = await res.json();
      if (data !== undefined && data !== null) {
        const freshStr = JSON.stringify(data);
        if (localStorage.getItem(key) !== freshStr) {
          localStorage.setItem(key, freshStr);
          changed = true;
        }
      }
    }

    if (changed) {
      const oldPmCount = sealedEnvelopes.length;

      users = JSON.parse(localStorage.getItem('min_users')) || {};
      posts = Object.values(JSON.parse(localStorage.getItem('min_posts')) || []);
      sealedEnvelopes = Object.values(JSON.parse(localStorage.getItem('min_pm')) || []);
      friendLinks = Object.values(JSON.parse(localStorage.getItem('min_friends')) || []);
      groups = JSON.parse(localStorage.getItem('min_groups')) || {};

      // Проверяем, появилось ли новое сообщение именно в наших каналах
      if (sealedEnvelopes.length > oldPmCount && currentUser && sessionStorage.getItem('min_priv_jwk')) {
        const newEnvelopes = sealedEnvelopes.slice(oldPmCount);
        const myTags = new Set();

        for (const uname of Object.keys(users)) {
          if (uname === currentUser) continue;
          const ch = await getSharedChannelCrypto(uname);
          if (ch) myTags.add(ch.blindChannelTag);
        }

        // Играем звук, только если новый конверт адресован нам и не был отправлен только что нами самими
        const hasIncomingForMe = newEnvelopes.some(env => myTags.has(env.tag));
        if (hasIncomingForMe && !window._justSentPm && typeof playNotificationSound === 'function') {
          playNotificationSound();
        }
      }
    }

    return changed;
  } catch (e) {
    return false;
  }
}

    


      const data = await res.json();
      if (data !== undefined && data !== null) {
        const freshStr = JSON.stringify(data);
        if (localStorage.getItem(key) !== freshStr) {
          localStorage.setItem(key, freshStr);
          changed = true;
        }
      }
    }

    if (changed) {
      users = JSON.parse(localStorage.getItem('min_users')) || {};
      posts = JSON.parse(localStorage.getItem('min_posts')) || [];
      sealedEnvelopes = JSON.parse(localStorage.getItem('min_pm')) || [];
      friendLinks = JSON.parse(localStorage.getItem('min_friends')) || [];
      groups = JSON.parse(localStorage.getItem('min_groups')) || {};
    }
    return changed;
  } catch (e) {
    return false;
  }
}


window.addEventListener('DOMContentLoaded', applyAppSettings);

const notificationSound = new Audio('zvuk-aski.mp3');

function playNotificationSound() {
    notificationSound.currentTime = 0;
    notificationSound.play().catch(error => {
        console.warn('Не удалось воспроизвести звук:', error);
    });
}




