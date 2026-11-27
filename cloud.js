// ===== Firebase とのやりとりの係 =====
// 家計簿・マイルストーンと同じ Firebase のプロジェクトを使う（管理者は同じアカウントでログインできる）
//
// Firebase のデータの置き方：
//   groups / （グループの番号）
//     → { name, defaultZoom, members: [{ id, name }],
//         admins: [管理者の番号, …], adminNames: { 管理者の番号: 名前 },
//         redeemCode: 最後に使われたコード（使うと消えるので、もう使えない）, createdAt }
//     ※ メールアドレスは、グループのデータには入れない（URL を知っている人なら見られるため）
//   groups / （グループの番号） / events / （活動の番号）
//     → { date, time, title, zoom, memo, rsvp: { メンバーのid: "yes"|"no" }, attended: [メンバーのid] か null }
//   groups / （グループの番号） / invites / （8けたのコード）
//     → { createdAt, expiresAt }  管理者を増やすためのコード。管理者しか見られない。1回使うと消える
//
// だれが何をできるかは、Firebase の「ルール」で守っている（画面でボタンを隠すだけでなく）：
//   ・グループの番号を知っている人（URL をもらった人）は、見られる
//   ・メンバー（ログインなし）は、自分の名前を1人分足すことと、
//     実際の出欠をつける前の活動の「答え（rsvp）」だけ変えられる
//   ・それ以外（活動の追加・変更・削除、実際の出欠、メンバー、設定）は、管理者だけ

// Firebase のプロジェクトの「住所」（家計簿と同じ）。パスワードではないので、公開しても大丈夫
const firebaseConfig = {
  apiKey: "AIzaSyAqTbNbC_tEyAWxxzUFgTTK4IiB4vE9g58",
  authDomain: "kakeibo-99608.firebaseapp.com",
  projectId: "kakeibo-99608",
  storageBucket: "kakeibo-99608.firebasestorage.app",
  messagingSenderId: "783392599707",
  appId: "1:783392599707:web:184a69e465a81e3d9c203e",
};

if (typeof firebase === "undefined") {
  // Firebase の部品を読みこめなかった（ネットにつながっていないなど）
  appState = "offline";
  render();
} else {
  startCloud();
}

function startCloud() {
  // "attendance" という名前で始める。家計簿・マイルストーンと同じサイト（yolo-vision.github.io）に
  // 置くので、名前を分けておかないと、ここでログアウトしたときに家計簿の同期までログアウトしてしまう
  const app = firebase.initializeApp(firebaseConfig, "attendance");
  const auth = app.auth();          // ログインの係
  const db = app.firestore();       // データ置き場の係
  const FieldValue = firebase.firestore.FieldValue;
  auth.languageCode = "ja";         // パスワード再設定のメールを日本語にする

  // ネットが切れても、前に読みこんだデータで開けるようにする
  db.enablePersistence({ synchronizeTabs: true }).catch(function () {
    // 使えないブラウザもある。そのときは、開いているあいだだけ覚えておく
  });

  let user = null;          // ログインしている人（していなければ null）
  let groupData = null;     // 今のグループの中身（管理者の一覧なども入っている）
  let eventsLoaded = false; // 活動を受け取ったか
  let stopGroup = null;     // 受け取りをやめる関数
  let stopEvents = null;
  let adminGroups = [];     // ログインした人が管理者のグループ [{ id, name }]
  let tidying = false;      // 管理者の名前の書きこみ・古いメールアドレスの片づけの途中か

  function groupRef() {
    return db.collection("groups").doc(groupId);
  }

  function eventsRef() {
    return groupRef().collection("events");
  }

  // ===== グループのデータを受け取り続ける =====
  function listenGroup() {
    if (stopGroup) stopGroup();
    if (stopEvents) stopEvents();
    groupData = null;
    eventsLoaded = false;
    appState = "loading";
    render();

    // グループ（名前・メンバー・管理者）
    // includeMetadataChanges = 中身が同じでも「ネットで確かめた」という知らせも受け取る
    // （無いグループのとき、機械の中の記憶の「無い」のあとに、ネットの「無い」が届かず、読みこみ中のままになるのを防ぐ）
    stopGroup = groupRef().onSnapshot({ includeMetadataChanges: true }, function (doc) {
      if (!doc.exists) {
        // ネットから確かめたうえで無いときだけ「見つからない」（読みこみ途中の空っぽは待つ）
        if (!doc.metadata.fromCache) {
          appState = "not-found";
          render();
        }
        return;
      }
      groupData = doc.data();
      data.group = { name: groupData.name || "", defaultZoom: groupData.defaultZoom || "" };
      data.members = groupData.members || [];
      updated();
    }, function (error) {
      console.error(error);
      appState = "not-found";
      render();
    });

    // 活動
    stopEvents = eventsRef().onSnapshot(function (snapshot) {
      data.events = snapshot.docs.map(function (doc) {
        return Object.assign({ rsvp: {}, attended: null }, doc.data(), { id: doc.id });
      });
      eventsLoaded = true;
      updated();
    }, showCloudError);
  }

  // データか、ログインの状態が変わったら
  function updated() {
    isAdmin = Boolean(user && groupData && (groupData.admins || []).includes(user.uid));
    if (groupData && eventsLoaded) appState = "ready";
    tidyAdminData();
    render();
  }

  // 管理者のとき：管理者の一覧に出す自分の名前を、登録した名前にそろえる。
  // 前の版で入れていたメールアドレス（adminEmails・inviteEmails）があれば消す（個人情報なので）
  function tidyAdminData() {
    if (!isAdmin || tidying || appState !== "ready") return;
    const changes = {};
    const names = groupData.adminNames || {};
    const myName = me() ? me().name : "";
    if (myName && names[user.uid] !== myName) changes["adminNames." + user.uid] = myName;
    if ("adminEmails" in groupData) changes.adminEmails = FieldValue.delete();
    if ("inviteEmails" in groupData) changes.inviteEmails = FieldValue.delete();
    if (Object.keys(changes).length === 0) return;
    tidying = true;
    groupRef().update(changes).catch(showCloudError).finally(function () {
      tidying = false;
    });
  }

  // ログインした人が管理者のグループを探す
  async function loadAdminGroups() {
    if (!user) {
      adminGroups = [];
      return;
    }
    try {
      const snapshot = await db.collection("groups").where("admins", "array-contains", user.uid).get();
      adminGroups = snapshot.docs.map(function (doc) { return { id: doc.id, name: doc.data().name }; });
    } catch (error) {
      console.error(error);
      adminGroups = [];
    }
  }

  // ===== ログインの状態が変わったとき（開いたとき・ログイン・ログアウト） =====
  auth.onAuthStateChanged(async function (newUser) {
    user = newUser;
    updated(); // 管理者かどうかを、すぐ画面に反映
    await loadAdminGroups();
    // URL が無くても、管理者のグループが1つだけなら、それを開く（新しい機械でログインしたとき）
    if (!groupId && adminGroups.length === 1) {
      openGroup(adminGroups[0].id);
      return;
    }
    render();
  });

  function openGroup(id) {
    setGroup(id);
    listenGroup();
  }

  if (groupId) listenGroup();

  // ===== script.js から使う道具 =====
  cloud = {
    user: function () { return user; },
    adminGroups: function () { return adminGroups; },
    openGroup: openGroup,

    // 管理者の一覧（名前つき）
    adminInfo: function () {
      const names = (groupData && groupData.adminNames) || {};
      return {
        admins: ((groupData && groupData.admins) || []).map(function (uid) { return { uid: uid, name: names[uid] || "" }; }),
      };
    },

    login: function (kind, email, password) {
      return kind === "signup"
        ? auth.createUserWithEmailAndPassword(email, password)
        : auth.signInWithEmailAndPassword(email, password);
    },
    resetPassword: function (email) {
      return auth.sendPasswordResetEmail(email);
    },
    logout: function () {
      return auth.signOut();
    },

    // 新しいグループを作る（番号は Firebase が作る、推測できない20文字）
    createGroup: async function (name) {
      const ref = db.collection("groups").doc();
      await ref.set({
        name: name,
        defaultZoom: "",
        members: [],
        admins: [user.uid],
        adminNames: { [user.uid]: "" },
        createdAt: FieldValue.serverTimestamp(),
      });
      adminGroups.push({ id: ref.id, name: name });
      openGroup(ref.id);
    },

    // メンバーの答え（value が null なら取り消し）
    setAnswer: function (eventId, memberId, value) {
      return eventsRef().doc(eventId).update({
        ["rsvp." + memberId]: value === null ? FieldValue.delete() : value,
      });
    },

    addEvent: function (id, fields) {
      return eventsRef().doc(id).set(fields);
    },
    updateEvent: function (id, fields) {
      return eventsRef().doc(id).update(fields);
    },
    deleteEvent: function (id) {
      return eventsRef().doc(id).delete();
    },
    setAttended: function (id, attended) {
      return eventsRef().doc(id).update({ attended: attended });
    },

    // グループの名前・いつものリンク・メンバーなど
    saveGroupFields: function (fields) {
      return groupRef().update(fields);
    },

    // メンバーが自分で名前を登録する（一覧の最後に1人足す。ほかの人と同時でも消し合わない）
    registerMember: function (member) {
      return groupRef().update({ members: FieldValue.arrayUnion(member) });
    },

    removeAdmin: function (uid) {
      return groupRef().update({
        admins: FieldValue.arrayRemove(uid),
        ["adminNames." + uid]: FieldValue.delete(),
      });
    },

    // ===== 管理者を増やすコード（8けた） =====
    // まだ使える（期限が切れていない）コード [{ code, expiresAt }]
    listCodes: async function () {
      const snapshot = await groupRef().collection("invites").get();
      const now = Date.now();
      return snapshot.docs
        .map(function (doc) { return { code: doc.id, expiresAt: doc.data().expiresAt.toDate() }; })
        .filter(function (c) { return c.expiresAt.getTime() > now; });
    },

    // 新しいコードを作る（前のコードは全部消す）。24時間だけ使える
    makeCode: async function () {
      const codes = groupRef().collection("invites");
      const old = await codes.get();
      // 8けたの数字を、予想されにくい作り方（crypto）で作る
      const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 100000000).padStart(8, "0");
      const expiresAt = firebase.firestore.Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000);
      const batch = db.batch(); // batch = いくつかの書きこみを、まとめて一度に
      old.forEach(function (doc) { batch.delete(doc.ref); });
      batch.set(codes.doc(code), { createdAt: FieldValue.serverTimestamp(), expiresAt: expiresAt });
      await batch.commit();
      return { code: code, expiresAt: expiresAt.toDate() };
    },

    cancelCode: function (code) {
      return groupRef().collection("invites").doc(code).delete();
    },

    // コードを使って管理者になる。
    // ログインしていなければ「匿名」でログインして（メールなしで、この機械を見分ける番号をもらう）、
    // 「自分を管理者に加える」と「コードを消す」を、まとめて一度に書きこむ（ルールが正しいコードか確かめる）
    redeemCode: async function (code, name) {
      let current = auth.currentUser;
      if (!current) current = (await auth.signInAnonymously()).user;
      const batch = db.batch();
      batch.update(groupRef(), {
        admins: FieldValue.arrayUnion(current.uid),
        ["adminNames." + current.uid]: name || "",
        redeemCode: code,
      });
      batch.delete(groupRef().collection("invites").doc(code));
      await batch.commit();
    },
  };
  render();
}
