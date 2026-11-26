// ===== Firebase とのやりとりの係 =====
// 家計簿・マイルストーンと同じ Firebase のプロジェクトを使う（管理者は同じアカウントでログインできる）
//
// Firebase のデータの置き方：
//   groups / （グループの番号）
//     → { name, defaultZoom, members: [{ id, name }],
//         admins: [管理者の番号, …], adminEmails: { 管理者の番号: メール },
//         inviteEmails: [ログインしたら管理者になる人のメール, …], createdAt }
//   groups / （グループの番号） / events / （活動の番号）
//     → { date, time, title, zoom, memo, rsvp: { メンバーのid: "yes"|"no" }, attended: [メンバーのid] か null }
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
  let accepting = false;    // 管理者になる手続き中か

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
    acceptInvite();
    render();
  }

  // 管理者に招待されたメールアドレスでログインしたら、自分を管理者に加える
  function acceptInvite() {
    if (!user || !groupData || isAdmin || accepting || !user.email) return;
    const email = user.email.toLowerCase();
    if (!(groupData.inviteEmails || []).includes(email)) return;
    accepting = true;
    groupRef().update({
      admins: FieldValue.arrayUnion(user.uid),
      inviteEmails: FieldValue.arrayRemove(email),
      ["adminEmails." + user.uid]: email,
    }).then(function () {
      showToast("このグループの管理者になりました");
    }).catch(showCloudError).finally(function () {
      accepting = false;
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

    // 管理者の一覧と、ログイン待ちのメール
    adminInfo: function () {
      const emails = (groupData && groupData.adminEmails) || {};
      return {
        admins: ((groupData && groupData.admins) || []).map(function (uid) { return { uid: uid, email: emails[uid] }; }),
        invites: (groupData && groupData.inviteEmails) || [],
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
        adminEmails: { [user.uid]: (user.email || "").toLowerCase() },
        inviteEmails: [],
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

    invite: function (email) {
      return groupRef().update({ inviteEmails: FieldValue.arrayUnion(email) });
    },
    cancelInvite: function (email) {
      return groupRef().update({ inviteEmails: FieldValue.arrayRemove(email) });
    },
    removeAdmin: function (uid) {
      return groupRef().update({
        admins: FieldValue.arrayRemove(uid),
        ["adminEmails." + uid]: FieldValue.delete(),
      });
    },
  };
  render();
}
