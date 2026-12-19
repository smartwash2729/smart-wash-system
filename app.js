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
  deleteDoc,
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
const LAUNDRY_WA = "01030001079";
let currentProfile = null;
let deferredPrompt = null;
let allCustomers = [];
let allOrders = [];
let allPayments = [];
let allExpenses = [];
let activePayOrder = null;
let editingStaffId = null;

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
    el.classList.toggle("hidden", !(isSuper || perms.has(needed)));
  });
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function getEffectiveStatus(order) {
  if (order.status === "delivered" || order.status === "cancelled") return order.status;
  if (order.dueDate && order.dueDate < todayISO()) return "late";
  return order.status || "new";
}

function statusBadge(status) {
  const map = {
    new: ["جديد", "badge-new"],
    in_progress: ["تحت التجهيز", "badge-progress"],
    ready: ["جاهز للتسليم", "badge-ready"],
    delivered: ["تم التسليم", "badge-delivered"],
    late: ["متأخر", "badge-late"]
  };
  const [label, cls] = map[status] || ["جديد", "badge-new"];
  return `<span class="badge ${cls}">${label}</span>`;
}

function normalizeEgPhone(phone) {
  const digits = (phone || "").replace(/\D/g, "");
  if (digits.startsWith("20")) return digits;
  if (digits.startsWith("0")) return `2${digits}`;
  return digits;
}

function buildWaLink(order) {
  const phone = normalizeEgPhone(order.custPhone);
  const statusLabel = {
    new: "جديد (قيد الاستلام)",
    in_progress: "تحت التجهيز",
    ready: "جاهز للتسليم",
    delivered: "تم التسليم"
  }[order.status] || "قيد المتابعة";
  const msg =
    `مرحباً ${order.custName}،\n` +
    `طلبك في *Smart Wash* رقم *${order.orderNo}* حالته: ${statusLabel}.\n` +
    `موعد التسليم: ${order.dueDate || "-"}\n` +
    `الإجمالي: ${order.total || 0} ج.م | المدفوع: ${order.paid || 0} ج.م | المتبقي: ${order.remaining || 0} ج.م\n` +
    `للتواصل: ${LAUNDRY_WA}`;
  return `https://wa.me/${phone}?text=${encodeURIComponent(msg)}`;
}

function openReceipt(order) {
  const rows = (order.items || [])
    .map((it) => {
      const dims = it.type === "سجاد" ? `${it.a}×${it.b} م` : `${it.a} قطعة`;
      return `<tr><td>${it.type}</td><td>${dims}</td><td>${it.price}</td><td>${Number(it.lineTotal || 0).toFixed(0)}</td></tr>`;
    })
    .join("");

  document.getElementById("receiptContent").innerHTML = `
    <div class="receipt-head">
      <div style="display:flex;gap:10px;align-items:center;">
        <img src="./logo.jpg" alt="Smart Wash" />
        <div>
          <h3 style="margin:0;color:#062863;">Smart Wash</h3>
          <div style="font-size:12px;color:#64748b;">واتساب: ${LAUNDRY_WA}</div>
        </div>
      </div>
      <div style="text-align:left;font-size:13px;">
        <div><strong>رقم الطلب:</strong> ${order.orderNo}</div>
        <div><strong>التسليم:</strong> ${order.dueDate || "-"}</div>
      </div>
    </div>
    <p style="margin:6px 0;"><strong>العميل:</strong> ${order.custName} (${order.custCode}) — <strong>الهاتف:</strong> ${order.custPhone}</p>
    <table style="margin-top:8px;">
      <thead><tr><th>الصنف</th><th>المقاس/العدد</th><th>السعر</th><th>الإجمالي</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div style="margin-top:12px;line-height:1.9;">
      <div><strong>الإجمالي:</strong> ${order.total || 0} ج.م</div>
      <div><strong>المدفوع:</strong> ${order.paid || 0} ج.م (${order.payMethod || "كاش"})</div>
      <div><strong>المتبقي:</strong> ${order.remaining || 0} ج.م</div>
      ${order.notes ? `<div><strong>ملاحظات:</strong> ${order.notes}</div>` : ""}
    </div>
  `;
  document.getElementById("receiptModal").classList.remove("hidden");
}

document.getElementById("printReceiptBtn").addEventListener("click", () => window.print());
document.getElementById("closeReceiptBtn").addEventListener("click", () => {
  document.getElementById("receiptModal").classList.add("hidden");
});

function downloadCsv(filename, headers, rows) {
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const csv = "\uFEFF" + [headers.map(esc).join(","), ...rows.map((r) => r.map(esc).join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// تسجيل الدخول والخروج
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
  document.getElementById("currentUserBadge").textContent = `${currentProfile.name} (${currentProfile.role})`;
  applyPermissions(currentProfile);
  await writeActivityLog("LOGIN", "تسجيل دخول إلى النظام");
  subscribeStaff();
  subscribeLogs();
  subscribeCustomers();
  subscribeOrders();
  subscribePayments();
  subscribeExpenses();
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

// ========================
// العملاء والطلبات
// ========================
const itemsContainer = document.getElementById("orderItemsContainer");

function createItemRow() {
  const row = document.createElement("div");
  row.className = "item-row";
  row.innerHTML = `
    <div>
      <label>المنتج</label>
      <select class="it-type">
        <option value="سجاد">سجاد (بالمتر)</option>
        <option value="بطاطين">بطاطين (بالقطعة)</option>
        <option value="لحاف">لحاف (بالقطعة)</option>
      </select>
    </div>
    <div>
      <label class="lbl-a">الطول (م)</label>
      <input type="number" step="0.1" min="0" value="1" class="it-a" />
    </div>
    <div>
      <label class="lbl-b">العرض (م)</label>
      <input type="number" step="0.1" min="0" value="1" class="it-b" />
    </div>
    <div>
      <label class="lbl-price">سعر المتر</label>
      <input type="number" step="1" min="0" value="35" class="it-price" />
    </div>
    <div>
      <label>الإجمالي</label>
      <input type="text" class="it-total" readonly value="35" />
    </div>
    <button type="button" class="btn btn-danger btn-del-item" style="margin-bottom:12px;">حذف</button>
  `;

  const typeSel = row.querySelector(".it-type");
  const aInput = row.querySelector(".it-a");
  const bInput = row.querySelector(".it-b");
  const priceInput = row.querySelector(".it-price");
  const lblA = row.querySelector(".lbl-a");
  const lblB = row.querySelector(".lbl-b");
  const lblPrice = row.querySelector(".lbl-price");

  function syncLabels() {
    if (typeSel.value === "سجاد") {
      lblA.textContent = "الطول (م)";
      lblB.textContent = "العرض (م)";
      bInput.parentElement.style.display = "block";
      lblPrice.textContent = "سعر المتر";
    } else {
      lblA.textContent = "عدد القطع";
      bInput.parentElement.style.display = "none";
      lblPrice.textContent = "سعر القطعة";
    }
    recalcOrderTotals();
  }

  typeSel.addEventListener("change", syncLabels);
  [aInput, bInput, priceInput].forEach((inp) => inp.addEventListener("input", recalcOrderTotals));
  row.querySelector(".btn-del-item").addEventListener("click", () => {
    row.remove();
    recalcOrderTotals();
  });

  itemsContainer.appendChild(row);
  syncLabels();
}

function recalcOrderTotals() {
  let subtotal = 0;
  itemsContainer.querySelectorAll(".item-row").forEach((row) => {
    const type = row.querySelector(".it-type").value;
    const a = parseFloat(row.querySelector(".it-a").value) || 0;
    const b = parseFloat(row.querySelector(".it-b").value) || 0;
    const price = parseFloat(row.querySelector(".it-price").value) || 0;
    const lineTotal = type === "سجاد" ? a * b * price : a * price;
    row.querySelector(".it-total").value = lineTotal.toFixed(2);
    subtotal += lineTotal;
  });
  const discount = parseFloat(document.getElementById("orderDiscount").value) || 0;
  const total = Math.max(0, subtotal - discount);
  const paid = parseFloat(document.getElementById("orderPaid").value) || 0;
  const remaining = Math.max(0, total - paid);

  document.getElementById("calcSubtotal").textContent = subtotal.toFixed(0);
  document.getElementById("calcTotal").textContent = total.toFixed(0);
  document.getElementById("calcRemaining").textContent = remaining.toFixed(0);
}

document.getElementById("addItemBtn").addEventListener("click", createItemRow);
document.getElementById("orderDiscount").addEventListener("input", recalcOrderTotals);
document.getElementById("orderPaid").addEventListener("input", recalcOrderTotals);
createItemRow();

document.getElementById("custLookup").addEventListener("input", (e) => {
  const q = e.target.value.trim().toLowerCase();
  if (!q) return;
  const found = allCustomers.find(
    (c) => (c.phone || "").includes(q) || (c.code || "").toLowerCase() === q
  );
  if (found) {
    document.getElementById("custCode").value = found.code || "";
    document.getElementById("custName").value = found.name || "";
    document.getElementById("custPhone").value = found.phone || "";
    document.getElementById("custPhone2").value = found.phone2 || "";
    document.getElementById("custAddress").value = found.address || "";
  }
});

document.getElementById("orderForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const msg = document.getElementById("orderMsg");
  msg.textContent = "";

  const name = document.getElementById("custName").value.trim();
  const phone = document.getElementById("custPhone").value.trim();
  const phone2 = document.getElementById("custPhone2").value.trim();
  const address = document.getElementById("custAddress").value.trim();
  let custCode = document.getElementById("custCode").value.trim();

  const items = [];
  itemsContainer.querySelectorAll(".item-row").forEach((row) => {
    const type = row.querySelector(".it-type").value;
    const a = parseFloat(row.querySelector(".it-a").value) || 0;
    const b = parseFloat(row.querySelector(".it-b").value) || 0;
    const price = parseFloat(row.querySelector(".it-price").value) || 0;
    const lineTotal = type === "سجاد" ? a * b * price : a * price;
    if (lineTotal > 0) items.push({ type, a, b, price, lineTotal });
  });

  if (!items.length) {
    msg.style.color = "#d92d20";
    msg.textContent = "أضف منتجاً واحداً على الأقل بسعر صحيح.";
    return;
  }

  const existingCust = allCustomers.find((c) => c.phone === phone || (custCode && c.code === custCode));
  if (!existingCust) {
    custCode = `C-${1001 + allCustomers.length}`;
    await setDoc(doc(db, "customers", custCode), {
      code: custCode,
      name,
      phone,
      phone2,
      address,
      createdAt: serverTimestamp()
    });
  } else {
    custCode = existingCust.code;
  }

  const orderNo = `SW-${1001 + allOrders.length}`;
  const subtotal = items.reduce((s, i) => s + i.lineTotal, 0);
  const discount = parseFloat(document.getElementById("orderDiscount").value) || 0;
  const total = Math.max(0, subtotal - discount);
  const paid = parseFloat(document.getElementById("orderPaid").value) || 0;
  const remaining = Math.max(0, total - paid);
  const payMethod = document.getElementById("orderPayMethod").value;
  const dueDate = document.getElementById("orderDueDate").value;
  const notes = document.getElementById("orderNotes").value.trim();

  const orderObj = {
    orderNo,
    custCode,
    custName: name,
    custPhone: phone,
    items,
    subtotal,
    discount,
    total,
    paid,
    remaining,
    payMethod,
    dueDate,
    notes,
    status: "new",
    createdBy: currentProfile?.username || "admin",
    createdAt: serverTimestamp()
  };

  await setDoc(doc(db, "orders", orderNo), orderObj);

  if (paid > 0) {
    await addDoc(collection(db, "payments"), {
      orderNo,
      custCode,
      custName: name,
      type: "payment",
      amount: paid,
      method: payMethod,
      recordedBy: currentProfile?.username || "admin",
      createdAt: serverTimestamp()
    });
  }

  await writeActivityLog("ORDER_CREATE", `تسجيل طلب ${orderNo} للعميل ${name} بإجمالي ${total} ج.م`);
  msg.style.color = "#15803d";
  msg.textContent = `تم تسجيل الطلب بنجاح برقم ${orderNo}`;
  openReceipt(orderObj);
  e.target.reset();
  itemsContainer.innerHTML = "";
  createItemRow();
});

function subscribeCustomers() {
  onSnapshot(collection(db, "customers"), (snap) => {
    allCustomers = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderCustomers();
  });
}

function renderCustomers() {
  const tbody = document.getElementById("customersTableBody");
  const q = (document.getElementById("customerSearchInput").value || "").trim().toLowerCase();
  tbody.innerHTML = "";
  allCustomers
    .filter((c) => !q || (c.name || "").toLowerCase().includes(q) || (c.code || "").toLowerCase().includes(q) || (c.phone || "").includes(q))
    .forEach((c) => {
      const custOrders = allOrders.filter((o) => o.custCode === c.code);
      const due = custOrders.reduce((s, o) => s + (o.remaining || 0), 0);
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${c.code}</td>
        <td>${c.name}</td>
        <td>${c.phone}</td>
        <td>${c.address || "-"}</td>
        <td>${custOrders.length}</td>
        <td>${due.toFixed(0)} ج.م</td>
      `;
      tbody.appendChild(tr);
    });
}

document.getElementById("customerSearchInput").addEventListener("input", renderCustomers);

function subscribeOrders() {
  const q = query(collection(db, "orders"), orderBy("createdAt", "desc"));
  onSnapshot(q, (snap) => {
    allOrders = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderOrders();
    renderCustomers();
    recalcTreasury();
  });
}

function renderOrders() {
  const tbody = document.getElementById("ordersTableBody");
  const dueBody = document.getElementById("dueOrdersBody");
  const search = (document.getElementById("orderSearchInput").value || "").trim().toLowerCase();
  const today = todayISO();

  let cNew = 0, cProg = 0, cReady = 0, cLate = 0, sumPaid = 0, sumDue = 0;
  tbody.innerHTML = "";
  dueBody.innerHTML = "";

  allOrders.forEach((o) => {
    const eff = getEffectiveStatus(o);
    if (eff === "new") cNew++;
    if (eff === "in_progress") cProg++;
    if (eff === "ready") cReady++;
    if (eff === "late") cLate++;
    sumPaid += o.paid || 0;
    sumDue += o.remaining || 0;

    if (eff !== "delivered" && o.dueDate && o.dueDate <= today) {
      const dtr = document.createElement("tr");
      dtr.innerHTML = `
        <td>${o.orderNo}</td>
        <td>${o.custName}</td>
        <td>${o.custPhone}</td>
        <td>${o.dueDate}</td>
        <td>${o.remaining || 0} ج.م</td>
        <td>${statusBadge(eff)}</td>
      `;
      dueBody.appendChild(dtr);
    }

    const match = !search ||
      (o.orderNo || "").toLowerCase().includes(search) ||
      (o.custName || "").toLowerCase().includes(search) ||
      (o.custCode || "").toLowerCase().includes(search) ||
      (o.custPhone || "").includes(search);

    if (!match) return;

    const prods = (o.items || []).map((i) => i.type).join(" + ");
    const createdStr = o.createdAt?.toDate ? o.createdAt.toDate().toLocaleDateString("ar-EG") : "الآن";
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${o.orderNo}</td>
      <td>${o.custName} (${o.custCode})</td>
      <td>${o.custPhone}</td>
      <td>${prods}</td>
      <td>${createdStr}</td>
      <td>${o.dueDate || "-"}</td>
      <td>${o.total || 0}</td>
      <td>${o.paid || 0}</td>
      <td>${o.remaining || 0}</td>
      <td>
        <select class="status-select" data-order="${o.orderNo}" style="margin:0;padding:4px;">
          <option value="new" ${o.status === "new" ? "selected" : ""}>جديد</option>
          <option value="in_progress" ${o.status === "in_progress" ? "selected" : ""}>تحت التجهيز</option>
          <option value="ready" ${o.status === "ready" ? "selected" : ""}>جاهز للتسليم</option>
          <option value="delivered" ${o.status === "delivered" ? "selected" : ""}>تم التسليم</option>
        </select>
        ${eff === "late" ? statusBadge("late") : ""}
      </td>
      <td style="white-space:nowrap;">
        <button class="btn btn-ghost btn-receipt" data-order="${o.orderNo}">فاتورة</button>
        <a class="btn btn-ghost" href="${buildWaLink(o)}" target="_blank" rel="noopener">واتساب</a>
        ${(o.remaining || 0) > 0 ? `<button class="btn btn-ghost btn-pay" data-order="${o.orderNo}">تحصيل</button>` : ""}
      </td>
    `;
    tbody.appendChild(tr);
  });

  tbody.querySelectorAll(".status-select").forEach((sel) => {
    sel.addEventListener("change", async () => {
      const no = sel.dataset.order;
      await updateDoc(doc(db, "orders", no), { status: sel.value });
      await writeActivityLog("ORDER_STATUS", `تحديث حالة الطلب ${no} إلى ${sel.value}`);
    });
  });

  tbody.querySelectorAll(".btn-receipt").forEach((btn) => {
    btn.addEventListener("click", () => {
      const order = allOrders.find((o) => o.orderNo === btn.dataset.order);
      if (order) openReceipt(order);
    });
  });

  tbody.querySelectorAll(".btn-pay").forEach((btn) => {
    btn.addEventListener("click", () => {
      const order = allOrders.find((o) => o.orderNo === btn.dataset.order);
      if (!order) return;
      activePayOrder = order;
      document.getElementById("payModalOrderNo").textContent = order.orderNo;
      document.getElementById("payModalInfo").textContent =
        `العميل: ${order.custName} — المتبقي: ${order.remaining || 0} ج.م`;
      document.getElementById("payModalAmount").value = order.remaining || 0;
      document.getElementById("payModal").classList.remove("hidden");
    });
  });

  document.getElementById("statTotal").textContent = allOrders.length;
  document.getElementById("statNew").textContent = cNew;
  document.getElementById("statProgress").textContent = cProg;
  document.getElementById("statReady").textContent = cReady;
  document.getElementById("statLate").textContent = cLate;
  document.getElementById("statPaid").textContent = sumPaid.toFixed(0);
  document.getElementById("statDue").textContent = sumDue.toFixed(0);
}

document.getElementById("orderSearchInput").addEventListener("input", renderOrders);

document.getElementById("exportOrdersCsvBtn").addEventListener("click", () => {
  downloadCsv(
    `smart-wash-orders-${todayISO()}.csv`,
    ["رقم الطلب", "كود العميل", "العميل", "الهاتف", "التسليم", "الإجمالي", "المدفوع", "المتبقي", "الحالة"],
    allOrders.map((o) => [o.orderNo, o.custCode, o.custName, o.custPhone, o.dueDate, o.total, o.paid, o.remaining, o.status])
  );
});

// تحصيل دفعة جديدة
document.getElementById("closePayModal").addEventListener("click", () => {
  activePayOrder = null;
  document.getElementById("payModal").classList.add("hidden");
});

document.getElementById("payModalForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!activePayOrder) return;
  const amount = parseFloat(document.getElementById("payModalAmount").value) || 0;
  const method = document.getElementById("payModalMethod").value;
  if (amount <= 0) return;

  const newPaid = (activePayOrder.paid || 0) + amount;
  const newRemaining = Math.max(0, (activePayOrder.total || 0) - newPaid);

  await updateDoc(doc(db, "orders", activePayOrder.orderNo), {
    paid: newPaid,
    remaining: newRemaining
  });

  await addDoc(collection(db, "payments"), {
    orderNo: activePayOrder.orderNo,
    custCode: activePayOrder.custCode,
    custName: activePayOrder.custName,
    type: "payment",
    amount,
    method,
    recordedBy: currentProfile?.username || "admin",
    createdAt: serverTimestamp()
  });

  await writeActivityLog("PAYMENT_COLLECT", `تحصيل ${amount} ج.م (${method}) للطلب ${activePayOrder.orderNo}`);
  document.getElementById("payModal").classList.add("hidden");
  activePayOrder = null;
});

// ========================
// الخزنة والمحاسبة
// ========================
function subscribePayments() {
  const q = query(collection(db, "payments"), orderBy("createdAt", "desc"), limit(200));
  onSnapshot(q, (snap) => {
    allPayments = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderPayments();
    recalcTreasury();
  });
}

function subscribeExpenses() {
  const q = query(collection(db, "expenses"), orderBy("createdAt", "desc"), limit(200));
  onSnapshot(q, (snap) => {
    allExpenses = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderExpenses();
    recalcTreasury();
  });
}

function renderPayments() {
  const tbody = document.getElementById("paymentsTableBody");
  tbody.innerHTML = "";
  allPayments.forEach((p) => {
    const time = p.createdAt?.toDate ? p.createdAt.toDate().toLocaleString("ar-EG") : "الآن";
    const isReversal = p.type === "reversal";
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${time}</td>
      <td>${p.orderNo || "-"}</td>
      <td>${p.custName || "-"}</td>
      <td>${isReversal ? "عكس/تسوية" : "تحصيل"}</td>
      <td>${p.method || "-"}</td>
      <td>${Number(p.amount || 0).toFixed(0)} ج.م</td>
      <td>${p.recordedBy || "-"}</td>
      <td>
        ${!isReversal && !p.reversed
          ? `<button class="btn btn-ghost btn-rev" data-id="${p.id}">عكس</button>`
          : "—"}
      </td>
    `;
    tbody.appendChild(tr);
  });

  tbody.querySelectorAll(".btn-rev").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const p = allPayments.find((x) => x.id === btn.dataset.id);
      if (!p) return;
      const amt = Math.abs(Number(p.amount || 0));

      await updateDoc(doc(db, "payments", p.id), { reversed: true });
      await addDoc(collection(db, "payments"), {
        orderNo: p.orderNo,
        custCode: p.custCode,
        custName: p.custName,
        type: "reversal",
        refPaymentId: p.id,
        amount: -amt,
        method: p.method,
        recordedBy: currentProfile?.username || "admin",
        createdAt: serverTimestamp()
      });

      const orderSnap = await getDoc(doc(db, "orders", p.orderNo));
      if (orderSnap.exists()) {
        const od = orderSnap.data();
        const nextPaid = Math.max(0, (od.paid || 0) - amt);
        const nextRem = Math.max(0, (od.total || 0) - nextPaid);
        await updateDoc(doc(db, "orders", p.orderNo), { paid: nextPaid, remaining: nextRem });
      }

      await writeActivityLog("PAYMENT_REVERSAL", `عكس عملية تحصيل ${amt} ج.م للطلب ${p.orderNo}`);
    });
  });
}

document.getElementById("exportPaymentsCsvBtn").addEventListener("click", () => {
  downloadCsv(
    `smart-wash-payments-${todayISO()}.csv`,
    ["الطلب", "العميل", "النوع", "الطريقة", "المبلغ", "بواسطة"],
    allPayments.map((p) => [p.orderNo, p.custName, p.type, p.method, p.amount, p.recordedBy])
  );
});

function renderExpenses() {
  const tbody = document.getElementById("expensesTableBody");
  tbody.innerHTML = "";
  allExpenses.forEach((ex) => {
    const time = ex.createdAt?.toDate ? ex.createdAt.toDate().toLocaleString("ar-EG") : "الآن";
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${time}</td>
      <td>${ex.category || "-"}</td>
      <td>${ex.description || "-"}</td>
      <td>${ex.method || "-"}</td>
      <td>${Number(ex.amount || 0).toFixed(0)} ج.م</td>
      <td>${ex.recordedBy || "-"}</td>
    `;
    tbody.appendChild(tr);
  });
}

function recalcTreasury() {
  const methods = ["كاش", "InstaPay", "Vodafone Cash"];
  const netByMethod = { "كاش": 0, "InstaPay": 0, "Vodafone Cash": 0 };

  let totalCollected = 0;
  allPayments.forEach((p) => {
    const amt = Number(p.amount || 0);
    totalCollected += amt;
    if (methods.includes(p.method)) netByMethod[p.method] += amt;
  });

  let totalExpenses = 0;
  allExpenses.forEach((ex) => {
    const amt = Number(ex.amount || 0);
    totalExpenses += amt;
    if (methods.includes(ex.method)) netByMethod[ex.method] -= amt;
  });

  const totalSales = allOrders.reduce((s, o) => s + (o.status === "cancelled" ? 0 : Number(o.total || 0)), 0);
  const netProfit = totalSales - totalExpenses;

  document.getElementById("balCash").textContent = netByMethod["كاش"].toFixed(0);
  document.getElementById("balInsta").textContent = netByMethod["InstaPay"].toFixed(0);
  document.getElementById("balVoda").textContent = netByMethod["Vodafone Cash"].toFixed(0);
  document.getElementById("pnlSales").textContent = totalSales.toFixed(0);
  document.getElementById("pnlCollected").textContent = totalCollected.toFixed(0);
  document.getElementById("pnlExpenses").textContent = totalExpenses.toFixed(0);
  document.getElementById("pnlProfit").textContent = netProfit.toFixed(0);
}

document.getElementById("expenseForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const msg = document.getElementById("expMsg");
  msg.textContent = "";

  const amount = parseFloat(document.getElementById("expAmount").value) || 0;
  const customCat = document.getElementById("expCustomCat").value.trim();
  const category = customCat || document.getElementById("expCategory").value;
  const method = document.getElementById("expMethod").value;
  const description = document.getElementById("expDesc").value.trim();

  if (customCat) {
    const sel = document.getElementById("expCategory");
    if (![...sel.options].some((o) => o.value === customCat)) {
      const opt = document.createElement("option");
      opt.value = customCat;
      opt.textContent = customCat;
      sel.appendChild(opt);
    }
  }

  await addDoc(collection(db, "expenses"), {
    amount,
    category,
    method,
    description,
    recordedBy: currentProfile?.username || "admin",
    createdAt: serverTimestamp()
  });

  await writeActivityLog("EXPENSE_CREATE", `مصروف ${amount} ج.م (${category} - ${method}): ${description}`);
  msg.style.color = "#15803d";
  msg.textContent = "تم تسجيل المصروف.";
  e.target.reset();
});

document.getElementById("closeDayForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const msg = document.getElementById("closeMsg");
  const expectedCash = Number(document.getElementById("balCash").textContent) || 0;
  const actualCash = parseFloat(document.getElementById("actualCash").value) || 0;
  const diff = actualCash - expectedCash;
  const note = document.getElementById("closeNote").value.trim();

  await addDoc(collection(db, "cash_closings"), {
    date: todayISO(),
    expectedCash,
    actualCash,
    diff,
    note,
    closedBy: currentProfile?.username || "admin",
    createdAt: serverTimestamp()
  });

  await writeActivityLog("CASH_CLOSE", `إغلاق يومية ${todayISO()}: متوقع ${expectedCash} / فعلي ${actualCash} / فرق ${diff}`);
  msg.style.color = diff === 0 ? "#15803d" : "#b45309";
  msg.textContent = `تم الاعتماد. الفرق: ${diff.toFixed(0)} ج.م`;
  e.target.reset();
});

// ========================
// الموظفين وسجل النشاط
// ========================
document.getElementById("staffForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const msg = document.getElementById("staffMsg");
  msg.textContent = "";
  const name = document.getElementById("staffName").value.trim();
  const username = document.getElementById("staffUsername").value.trim().toLowerCase();
  const perms = [...document.querySelectorAll(".perms input:checked")].map((i) => i.value);
  const docId = editingStaffId || `pending_${username}`;

  await setDoc(
    doc(db, "users", docId),
    {
      name,
      username,
      email: `${username}${DOMAIN_SUFFIX}`,
      role: "staff",
      permissions: perms,
      active: true,
      updatedAt: serverTimestamp()
    },
    { merge: true }
  );

  await writeActivityLog(
    editingStaffId ? "STAFF_UPDATE" : "STAFF_SAVE",
    `${editingStaffId ? "تعديل" : "حفظ"} بيانات وصلاحيات الموظف ${username}`
  );
  editingStaffId = null;
  document.getElementById("staffUsername").disabled = false;
  msg.style.color = "#15803d";
  msg.textContent = "تم حفظ بيانات وصلاحيات الموظف بنجاح.";
  e.target.reset();
});

function subscribeStaff() {
  const tbody = document.getElementById("staffTableBody");
  onSnapshot(collection(db, "users"), (snap) => {
    tbody.innerHTML = "";
    snap.forEach((d) => {
      const u = d.data();
      const isSuper = u.role === "super_admin";
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${u.name || "-"}</td>
        <td>${u.username || "-"}</td>
        <td>${(u.permissions || []).join(", ") || u.role}</td>
        <td>${u.active === false ? "موقوف" : "نشط"}</td>
        <td style="white-space:nowrap;display:flex;gap:6px;">
          <button class="btn btn-ghost btn-edit-staff" data-id="${d.id}">تعديل</button>
          <button class="btn btn-ghost" data-toggle="${d.id}" data-active="${u.active !== false}">
            ${u.active === false ? "تفعيل" : "إيقاف"}
          </button>
          ${!isSuper ? `<button class="btn btn-danger btn-del-staff" data-id="${d.id}" data-user="${u.username || d.id}">حذف</button>` : ""}
        </td>
      `;
      tbody.appendChild(tr);
    });

    tbody.querySelectorAll(".btn-edit-staff").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.id;
        const snapDoc = await getDoc(doc(db, "users", id));
        if (!snapDoc.exists()) return;
        const u = snapDoc.data();
        editingStaffId = id;
        document.getElementById("staffName").value = u.name || "";
        document.getElementById("staffUsername").value = u.username || "";
        document.getElementById("staffUsername").disabled = true;
        const perms = new Set(u.permissions || []);
        document.querySelectorAll(".perms input").forEach((chk) => {
          chk.checked = perms.has(chk.value);
        });
        document.getElementById("staffMsg").style.color = "#062863";
        document.getElementById("staffMsg").textContent = `جاري تعديل: ${u.name || id}`;
      });
    });

    tbody.querySelectorAll("[data-toggle]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.toggle;
        const nextActive = btn.dataset.active !== "true";
        await updateDoc(doc(db, "users", id), { active: nextActive });
        await writeActivityLog("STAFF_STATUS", `${nextActive ? "تفعيل" : "إيقاف"} الحساب ${id}`);
      });
    });

    tbody.querySelectorAll(".btn-del-staff").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.id;
        const uname = btn.dataset.user;
        if (!confirm(`تأكيد حذف سجل الموظف (${uname}) من النظام؟`)) return;
        await deleteDoc(doc(db, "users", id));
        await writeActivityLog("STAFF_DELETE", `حذف سجل الموظف ${uname} (${id})`);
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
