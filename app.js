import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  updatePassword,
  EmailAuthProvider,
  reauthenticateWithCredential
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  collection,
  addDoc,
  query,
  orderBy,
  limit,
  onSnapshot,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyDBfCnFavUg7K6SO39N8GBd90IDwfv3ChM",
  authDomain: "smart-wash-a96da.firebaseapp.com",
  projectId: "smart-wash-a96da",
  storageBucket: "smart-wash-a96da.firebasestorage.app",
  messagingSenderId: "497200990909",
  appId: "1:497200990909:web:4256b2e64f801671c0c5d4",
  measurementId: "G-RYFT45LZQ2"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const DOMAIN_SUFFIX = "@smartwash.local";
let currentProfile = null;
let deferredPrompt = null;

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredPrompt = e;
  document.getElementById("installAppBtn").classList.remove("hidden");
});

document.getElementById("installAppBtn").addEventListener("click", async () => {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  await deferredPrompt.userChoice;
  deferredPrompt = null;
});

async function writeActivityLog(action, details) {
  if (!auth.currentUser) return;
  await addDoc(collection(db, "activity_logs"), {
    actorUid: auth.currentUser.uid,
    actorUsername: currentProfile?.username || auth.currentUser.email,
    action,
    details,
    createdAt: serverTimestamp()
  });
}

function applyPermissions(profile) {
  const isSuper = profile.role === "super_admin";
  const perms = new Set(profile.permissions || []);

  document.querySelectorAll("[data-perm]").forEach((el) => {
    const needed = el.dataset.perm;
    const allowed = isSuper || perms.has(needed);
    el.classList.toggle("hidden", !allowed);
  });
}

document.getElementById("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const errEl = document.getElementById("loginError");
  errEl.textContent = "";

  const rawUser = document.getElementById("loginUsername").value.trim().toLowerCase();
  const password = document.getElementById("loginPassword").value;
  const email = rawUser.includes("@") ? rawUser : `${rawUser}${DOMAIN_SUFFIX}`;

  try {
    await signInWithEmailAndPassword(auth, email, password);
  } catch {
    errEl.textContent = "بيانات الدخول غير صحيحة أو الحساب غير مفعل.";
  }
});

onAuthStateChanged(auth, async (user) => {
  const loginScreen = document.getElementById("loginScreen");
  const appShell = document.getElementById("appShell");

  if (!user) {
    currentProfile = null;
    appShell.classList.add("hidden");
    loginScreen.classList.remove("hidden");
    return;
  }

  const snap = await getDoc(doc(db, "users", user.uid));
  if (!snap.exists() || snap.data().active === false) {
    await signOut(auth);
    document.getElementById("loginError").textContent = "الحساب موقوف أو غير مربوط بصلاحيات.";
    return;
  }

  currentProfile = { uid: user.uid, ...snap.data() };
  loginScreen.classList.add("hidden");
  appShell.classList.remove("hidden");

  document.getElementById("currentUserBadge").textContent =
    `${currentProfile.name} (${currentProfile.role})`;

  applyPermissions(currentProfile);
  await writeActivityLog("LOGIN", "تسجيل دخول إلى النظام");
  subscribeStaff();
  subscribeLogs();
});

document.querySelectorAll(".nav-btn[data-tab]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
    document.getElementById(btn.dataset.tab).classList.remove("hidden");
    document.getElementById("pageTitle").textContent = btn.textContent;
  });
});

document.getElementById("logoutBtn").addEventListener("click", async () => {
  await writeActivityLog("LOGOUT", "تسجيل خروج من النظام");
  await signOut(auth);
});

document.getElementById("staffForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const msg = document.getElementById("staffMsg");
  msg.textContent = "";

  const name = document.getElementById("staffName").value.trim();
  const username = document.getElementById("staffUsername").value.trim().toLowerCase();
  const perms = [...document.querySelectorAll(".perms input:checked")].map((i) => i.value);

  // ملاحظة: إنشاء حساب Auth جديد من داخل المتصفح يتطلب Cloud Function أو Admin SDK
  // هنا نسجل ملف الصلاحيات المسبق في Firestore ليُربط عند تفعيل الحساب في Auth
  const docId = `pending_${username}`;
  await setDoc(doc(db, "users", docId), {
    name,
    username,
    email: `${username}${DOMAIN_SUFFIX}`,
    role: "staff",
    permissions: perms,
    active: true,
    updatedAt: serverTimestamp()
  });

  await writeActivityLog("STAFF_SAVE", `حفظ بيانات وصلاحيات الموظف ${username}`);
  msg.style.color = "#15803d";
  msg.textContent = "تم حفظ ملف الموظف. أنشئ له نفس البريد في Firebase Auth لتفعيل الدخول.";
  e.target.reset();
});

function subscribeStaff() {
  const tbody = document.getElementById("staffTableBody");
  onSnapshot(collection(db, "users"), (snap) => {
    tbody.innerHTML = "";
    snap.forEach((d) => {
      const u = d.data();
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${u.name || "-"}</td>
        <td>${u.username || "-"}</td>
        <td>${(u.permissions || []).join(", ") || u.role}</td>
        <td>${u.active === false ? "موقوف" : "نشط"}</td>
        <td><button class="btn btn-ghost" data-toggle="${d.id}" data-active="${u.active !== false}">
          ${u.active === false ? "تفعيل" : "إيقاف"}
        </button></td>
      `;
      tbody.appendChild(tr);
    });

    tbody.querySelectorAll("[data-toggle]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.toggle;
        const nextActive = btn.dataset.active !== "true";
        await updateDoc(doc(db, "users", id), { active: nextActive });
        await writeActivityLog("STAFF_STATUS", `${nextActive ? "تفعيل" : "إيقاف"} الحساب ${id}`);
      });
    });
  });
}

function subscribeLogs() {
  const tbody = document.getElementById("logsTableBody");
  const q = query(collection(db, "activity_logs"), orderBy("createdAt", "desc"), limit(50));
  onSnapshot(q, (snap) => {
    tbody.innerHTML = "";
    snap.forEach((d) => {
      const l = d.data();
      const time = l.createdAt?.toDate ? l.createdAt.toDate().toLocaleString("ar-EG") : "الآن";
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${time}</td>
        <td>${l.actorUsername || "-"}</td>
        <td>${l.action || "-"}</td>
        <td>${l.details || "-"}</td>
      `;
      tbody.appendChild(tr);
    });
  });
}

document.getElementById("passwordForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const msg = document.getElementById("passMsg");
  const user = auth.currentUser;
  const currentPass = document.getElementById("currentPass").value;
  const newPass = document.getElementById("newPass").value;

  try {
    const cred = EmailAuthProvider.credential(user.email, currentPass);
    await reauthenticateWithCredential(user, cred);
    await updatePassword(user, newPass);
    await writeActivityLog("PASSWORD_CHANGE", "تغيير كلمة المرور");
    msg.style.color = "#15803d";
    msg.textContent = "تم تحديث كلمة المرور بنجاح.";
    e.target.reset();
  } catch {
    msg.style.color = "#d92d20";
    msg.textContent = "تأكد من كلمة المرور الحالية.";
  }
});
