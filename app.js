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

// Звук уведомлений (zvuk-aski.mp3). Первая загрузка каждой коллекции проходит тихо.
const defaultMinSound = 'data:audio/mpeg;base64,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qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqpMQU1FMy45N6qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqr/+5Jk/4/wAABpAAAACAAADSAAAAEAAAGkAAAAIAAANIAAAASqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqTEFNRTMuOTeqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq//uSZP+P8AAAaQAAAAgAAA0gAAABAAABpAAAACAAADSAAAAEqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqkxBTUUzLjk3qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqv/7kmT/j/AAAGkAAAAIAAANIAAAAQAAAaQAAAAgAAA0gAAABKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqpUQUdPaC1vaCBpY3Egc291bmQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAyMDI0AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/w==';
const minSoundKey = () => 'min_notification_sound:' + currentUser;
let notificationAudio;

function readMinSound() {
    try {
        const saved = JSON.parse(localStorage.getItem(minSoundKey()));
        if (saved?.src?.startsWith('data:audio/')) return saved;
    } catch (error) {
        // При недоступном хранилище используем встроенный звук.
    }
    return null;
}

async function playNotificationSound() {
    if (notificationAudio && !notificationAudio.paused) return;
    const src = readMinSound()?.src || defaultMinSound;
    try {
        notificationAudio = new Audio(src);
        await notificationAudio.play();
    } catch (error) {
        if (error.name === 'NotAllowedError') return;
        if (src !== defaultMinSound) {
            notificationAudio = new Audio(defaultMinSound);
            await notificationAudio.play();
        }
    }
}

async function loadMinSound(file) {
    const src = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reader.onabort = reject;
        reader.readAsDataURL(file);
    });
    if (!src.startsWith('data:audio/')) throw new Error('Invalid type');
    await new Promise((resolve, reject) => {
        const audio = new Audio();
        const timer = setTimeout(() => finish(false), 10000);
        function finish(ok) {
            clearTimeout(timer);
            audio.oncanplay = audio.onerror = null;
            if (ok) resolve();
            else reject(new Error('Invalid audio'));
        }
        audio.oncanplay = () => finish(true);
        audio.onerror = () => finish(false);
        audio.preload = 'auto';
        audio.src = src;
    });
    return { name: file.name, src };
}

function mountMinSoundSettings() {
    if (!currentUser || document.getElementById('min-sound-settings')) return;
    const t = (ru, en) => appSettings.lang === 'en' ? en : ru;
    const panel = document.createElement('section');
    panel.id = 'min-sound-settings';
    panel.style.cssText = 'margin:16px auto;padding:14px;max-width:620px;box-sizing:border-box;border:1px solid #8899aa66;overflow-wrap:anywhere'




