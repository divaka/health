# 健康儀表板（登入空殼）

這個 repo 只有登入畫面與載入程式，**沒有任何健康資料**。
登入本人的 Google 帳號後，內容才從私人的 Firebase（Firestore／Storage）載入；
存取由 Firebase 安全規則把關，沒登入一律被拒。

由私人 repo 的 `_scripts/build-public.mjs` 產生，請勿直接修改。
