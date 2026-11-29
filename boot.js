/* ============================================================
   boot.js — 公開空殼（GitHub Pages）的載入程式（3.1）
   ------------------------------------------------------------
   公開 repo 只有：登入卡、樣式、fox-config.js、fox-cloud.js、這支。
   沒登入：只看得到登入卡，網頁原始碼裡也沒有任何健康內容。
   用 foxfirejack 登入後：從 Firestore site/ 拿回側欄＋各頁 HTML 與每支 JS 原文，
   依原本 index.html 的順序塞回頁面執行，最後補發 DOMContentLoaded，各模組照常初始化。
   本機版（index.html）不載入這支。
   ============================================================ */
(function () {
  const card = document.getElementById('fox-boot');
  const msg = card.querySelector('.fox-gate-msg');
  const sub = card.querySelector('.fox-gate-card > p');
  const btn = card.querySelector('.fox-gate-btn');
  let booted = false;

  const say = (text, isErr) => { msg.textContent = isErr ? text : ''; if (!isErr) sub.textContent = text; };

  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try { await window.foxCloud.login(); }
    catch (e) { if (!(e && e.code === 'auth/popup-closed-by-user')) say(e.message || '登入失敗', true); }
    btn.disabled = false;
  });

  async function boot() {
    if (booted) return; booted = true;
    btn.hidden = true; say('載入中…');
    try {
      const site = await window.foxCloud.loadSite();
      document.body.insertAdjacentHTML('afterbegin', site.html);
      if (site.title) document.title = site.title;
      for (const s of site.scripts) {
        const el = document.createElement('script');
        el.textContent = `${s.text}\n//# sourceURL=${s.name}.js`;
        document.body.appendChild(el);
      }
      watchMedia();
      document.dispatchEvent(new Event('DOMContentLoaded'));
      window.dispatchEvent(new CustomEvent('fox-auth', { detail: { user: window.foxCloud.user, ok: true } }));
      if (location.hash) window.dispatchEvent(new HashChangeEvent('hashchange'));
      card.hidden = true;
    } catch (e) {
      booted = false; btn.hidden = false;
      say('', false); say(`載入失敗：${e.message || e}`, true);
      sub.textContent = '個人醫療紀錄，只限本人。';
    }
  }

  /* 頁面裡所有 media/… 的圖片與連結（包含之後才畫出來的）都換成 Storage 下載網址。
     公開空殼沒有 media/，所以原路徑一律 404；換成網址前先藏起來，免得出現破圖 */
  function fixEl(el) {
    for (const attr of ['src', 'href']) {
      const v = el.getAttribute && el.getAttribute(attr);
      if (!v || !/^(\.\/)?media\//.test(v)) continue;
      el.dataset.foxMedia = v.replace(/^\.\//, '');
      if (attr === 'src') el.removeAttribute('src'); else el.setAttribute('href', '#');
      window.foxCloud.mediaUrl(el.dataset.foxMedia).then((u) => el.setAttribute(attr, u)).catch(() => { el.title = `雲端沒有這個檔：${el.dataset.foxMedia}`; });
    }
  }
  function watchMedia() {
    const scan = (root) => { if (root.nodeType !== 1) return; fixEl(root); root.querySelectorAll('img[src^="media/"],img[src^="./media/"],a[href^="media/"],a[href^="./media/"],source[src^="media/"]').forEach(fixEl); };
    scan(document.body);
    new MutationObserver((ms) => ms.forEach((m) => {
      if (m.type === 'attributes') fixEl(m.target); else m.addedNodes.forEach(scan);
    })).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['src', 'href'] });
  }

  function onAuth() {
    const fc = window.foxCloud;
    if (fc.ok) return boot();
    if (booted) return location.reload();   // 已載入後登出：重整回到只剩登入卡
    btn.hidden = false; sub.textContent = '個人醫療紀錄，只限本人。';
  }

  const start = () => { window.foxCloud.ready.then(onAuth); window.addEventListener('fox-auth', onAuth); };
  if (window.foxCloud) start(); else window.addEventListener('fox-cloud-loaded', start, { once: true });
})();
