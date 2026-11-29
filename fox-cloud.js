/* ============================================================
   fox-cloud.js — 個人雲（Firebase 專案 ai-foxfirejack-dashboard）
   ------------------------------------------------------------
   跟公司完全切開：
   - 不同 Firebase 專案、不同 Google 登入、不同 session（另取 app 名稱 'fox-health'，
     瀏覽器裡跟知識遊牧的登入各存各的，登出也互不影響）。
   - 只有本人的個人 Google 帳號登入才讀寫得到；真正擋人的是
     firebase/firestore.rules，這裡的 email 判斷只是讓畫面早點說清楚。
   - 設定來自 fox-config.js（window.FOX_FIREBASE_CONFIG，不進 git，
     由 _scripts/make-fox-config.py 產生）。

   對外（window.foxCloud）：
     ready            Promise，第一次確認完登入狀態就 resolve（值是 user 或 null）
     user / ok        目前登入者；ok＝是本人
     login() logout()
     getState(key)    → { value, updatedAt } | null   （Firestore state/{key}）
     setState(key, v) → updatedAt
     pushData()       把本機的健檢資料檔推到 health/{doc}
     pushSite()       把本機整個網站（body HTML＋每支 JS 原文）推到 site/{name}（3.1）
     loadSite()       → { html, scripts: [{ name, text }] }，公開空殼登入後用來拼回網站
     pushMedia(list)  把 media/ 的圖片與 PDF 上傳到 Storage（只傳新的或改過的；已傳清單記在 site/media-index）
     mediaUrl(path)   → Storage 的下載網址（雲端版把 media/… 換成這個）
   事件：window 'fox-auth'（detail: { user, ok }）
   ============================================================ */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.17.1/firebase-app.js';
import {
  getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signOut,
} from 'https://www.gstatic.com/firebasejs/12.17.1/firebase-auth.js';
import {
  getFirestore, doc, getDoc, setDoc, serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/12.17.1/firebase-firestore.js';
import {
  getStorage, ref as sref, uploadBytes, getDownloadURL,
} from 'https://www.gstatic.com/firebasejs/12.17.1/firebase-storage.js';

/* 本人 email 的 SHA-256（這支會出現在公開空殼，所以不寫明文 email；真正擋人的是 Firestore 規則） */
const OWNER_SHA256 = 'bebda690583e2ff4a006f42a7774fb82ec9b4fda55b8207775a79831d7bdec15';
const config = window.FOX_FIREBASE_CONFIG;
const sha256 = async (t) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].map((b) => b.toString(16).padStart(2, '0')).join('');
const isOwner = async (u) => !!u && !!u.emailVerified && (await sha256((u.email || '').toLowerCase())) === OWNER_SHA256;

let resolveReady;
const foxCloud = {
  configured: !!config,
  user: null,
  ok: false,
  ready: new Promise((r) => { resolveReady = r; }),
};

if (!config) {
  console.warn('[fox-cloud] 找不到 fox-config.js，請跑 python3 _scripts/make-fox-config.py');
  resolveReady(null);
} else {
  const app = initializeApp(config, 'fox-health');
  const auth = getAuth(app);
  const db = getFirestore(app);
  const storage = getStorage(app);
  const urlCache = new Map();
  const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', pdf: 'application/pdf' };

  Object.assign(foxCloud, {
    async login() {
      const p = new GoogleAuthProvider();
      p.setCustomParameters({ prompt: 'select_account' });
      const { user } = await signInWithPopup(auth, p);
      if (!(await isOwner(user))) {
        await signOut(auth);
        throw new Error(`${user.email} 不是授權帳號，請改用本人的個人 Google 帳號`);
      }
      return user;
    },
    logout: () => signOut(auth),

    async getState(key) {
      const s = await getDoc(doc(db, 'state', key));
      if (!s.exists()) return null;
      const d = s.data();
      return { value: JSON.parse(d.value), updatedAt: d.updatedAt?.toDate?.().toISOString() || null };
    },
    async setState(key, value) {
      await setDoc(doc(db, 'state', key), { value: JSON.stringify(value), updatedAt: serverTimestamp() });
      return new Date().toISOString();
    },

    /* 資料檔 → health/{doc}。sources＝{ id: 資料物件 }，由本機版 app.js 給（這支會公開，不寫資料變數名） */
    async pushData(sources, onStep) {
      if (!this.ok) throw new Error('還沒用 foxfirejack 登入');
      const out = [];
      for (const [id, v] of Object.entries(sources)) {
        if (v === undefined) { out.push({ id, skipped: true }); continue; }
        const json = JSON.stringify(v);
        if (json.length >= 950000) throw new Error(`${id} 太大（${Math.round(json.length / 1024)} KB），要拆檔`);
        await setDoc(doc(db, 'health', id), { json, updatedAt: serverTimestamp() });
        out.push({ id, kb: +(json.length / 1024).toFixed(1) });
        if (onStep) onStep(out[out.length - 1]);
      }
      return out;
    },
  });

  /* 空殼自己會帶的檔，不推上雲端 */
  const SHELL_SCRIPTS = new Set(['fox-config.js', 'fox-cloud.js', 'boot.js']);
  const siteName = (file) => file.replace(/\.js$/, '').toLowerCase();

  Object.assign(foxCloud, {
    async pushSite(onStep) {
      if (!this.ok) throw new Error('還沒用 foxfirejack 登入');
      const html = await (await fetch('index.html', { cache: 'no-store' })).text();
      const d = new DOMParser().parseFromString(html, 'text/html');
      const files = [...d.querySelectorAll('script[src]')].map((x) => x.getAttribute('src').split('?')[0]).filter((f) => !SHELL_SCRIPTS.has(f));
      d.querySelectorAll('script').forEach((x) => x.remove());
      const put = async (name, text) => {
        if (text.length >= 1000000) throw new Error(`${name} 太大（${Math.round(text.length / 1024)} KB）`);
        await setDoc(doc(db, 'site', name), { text, updatedAt: serverTimestamp() });
        const r = { id: name, kb: +(text.length / 1024).toFixed(1) };
        if (onStep) onStep(r);
        return r;
      };
      const out = [await put('app-html', d.body.innerHTML.trim())];
      for (const f of files) {
        const r = await fetch(f, { cache: 'no-store' });
        if (!r.ok) throw new Error(`讀不到 ${f}（${r.status}）`);
        out.push(await put(siteName(f), await r.text()));
      }
      out.push(await put('manifest', JSON.stringify({ scripts: files.map(siteName), title: d.title, at: new Date().toISOString() })));
      return out;
    },
    async pushMedia(list, onStep) {
      if (!this.ok) throw new Error('還沒用 foxfirejack 登入');
      const idxRef = doc(db, 'site', 'media-index');
      const idxSnap = await getDoc(idxRef);
      const done = idxSnap.exists() ? JSON.parse(idxSnap.data().text) : {};
      const todo = list.filter((f) => !done[f.path] || done[f.path].size !== f.size || done[f.path].mtime !== f.mtime);
      let n = 0, bytes = 0;
      for (const f of todo) {
        const r = await fetch(f.path.split('/').map(encodeURIComponent).join('/'), { cache: 'no-store' });
        if (!r.ok) throw new Error(`讀不到 ${f.path}（${r.status}）`);
        const ext = f.path.split('.').pop().toLowerCase();
        await uploadBytes(sref(storage, f.path), await r.blob(), { contentType: TYPES[ext] || 'application/octet-stream', cacheControl: 'private, max-age=31536000' });
        done[f.path] = { size: f.size, mtime: f.mtime };
        n++; bytes += f.size;
        if (onStep) onStep({ path: f.path, n, total: todo.length, mb: +(bytes / 1048576).toFixed(1) });
        if (n % 20 === 0) await setDoc(idxRef, { text: JSON.stringify(done), updatedAt: serverTimestamp() });   // 中途斷掉下次可以接著傳
      }
      await setDoc(idxRef, { text: JSON.stringify(done), updatedAt: serverTimestamp() });
      return { uploaded: n, skipped: list.length - todo.length, mb: +(bytes / 1048576).toFixed(1) };
    },
    async mediaUrl(path) {
      const p = decodeURIComponent(path.split(/[?#]/)[0]);
      if (!urlCache.has(p)) urlCache.set(p, getDownloadURL(sref(storage, p)));
      return urlCache.get(p);
    },
    async loadSite() {
      const get = async (name) => {
        const s = await getDoc(doc(db, 'site', name));
        if (!s.exists()) throw new Error(`雲端缺 site/${name}，請在本機版按「推上雲端」`);
        return s.data().text;
      };
      const manifest = JSON.parse(await get('manifest'));
      const [html, ...texts] = await Promise.all([get('app-html'), ...manifest.scripts.map(get)]);
      return { html, title: manifest.title, at: manifest.at, scripts: manifest.scripts.map((name, i) => ({ name, text: texts[i] })) };
    },
  });

  onAuthStateChanged(auth, async (u) => {
    foxCloud.user = u;
    foxCloud.ok = await isOwner(u);
    if (resolveReady) { resolveReady(u); resolveReady = null; }
    window.dispatchEvent(new CustomEvent('fox-auth', { detail: { user: u, ok: foxCloud.ok } }));
  });
}

window.foxCloud = foxCloud;
window.dispatchEvent(new Event('fox-cloud-loaded'));
