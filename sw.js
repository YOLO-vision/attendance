// ===== サービスワーカー =====
// アプリの裏で動く小さなプログラム。ページのファイルを読み込むときに間に入って、
// 「ネットにつながらないときは、前に保存しておいたファイルを使う」ようにする。

// 保存場所（キャッシュ）の名前。仕組みを大きく変えたときは、末尾の数字を上げる
const CACHE_NAME = "attendance-v6";

// 最初にまとめて保存しておくファイルの一覧
const FILES = [
  "./",
  "./index.html",
  "./style.css",
  "./script.js",
  "./cloud.js",
  "./manifest.json",
  "./icons/icon.svg",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png",
];

// --- インストールされたとき：ファイルをまとめて保存する ---
self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.addAll(FILES);
    })
  );
  self.skipWaiting(); // 新しいサービスワーカーをすぐに使い始める
});

// --- 使い始めるとき：古い名前の保存場所を消す（この出欠管理のものだけ） ---
self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (names) {
      return Promise.all(
        names
          .filter(function (name) { return name.startsWith("attendance-") && name !== CACHE_NAME; })
          .map(function (name) { return caches.delete(name); })
      );
    })
  );
  self.clients.claim();
});

// --- ファイルを読み込むたび：まずネットから、ダメなら保存したものを使う ---
// （ネット優先にしておくと、アプリを直したときに最新版がすぐ届く）
self.addEventListener("fetch", function (event) {
  if (event.request.method !== "GET") return; // 読み込み以外は何もしない
  // 外のサイトのファイル（Firebase など）は、ふつうに読み込んでもらう
  if (new URL(event.request.url).origin !== location.origin) return;

  // cache: "no-cache" = スマホが覚えている古い写しをそのまま使わず、毎回ネットに「新しくなった？」と確かめる
  // （ページを開くとき（navigate）だけは、決まりで付けられないので、そのまま）
  const request = event.request.mode === "navigate"
    ? event.request
    : new Request(event.request, { cache: "no-cache" });

  event.respondWith(
    fetch(request)
      .then(function (response) {
        // ネットから取れたら、次のために保存し直しておく
        const copy = response.clone();
        caches.open(CACHE_NAME).then(function (cache) {
          cache.put(event.request, copy);
        });
        return response;
      })
      .catch(function () {
        // ネットにつながらないときは、保存しておいたものを返す（「?g=番号」は気にしない）
        return caches.match(event.request, { ignoreSearch: true });
      })
  );
});
