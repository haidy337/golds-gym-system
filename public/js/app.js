const state = {
  user: null,
  settings: null,
  page: "dashboard",
  navOpen: true,
  loginError: "",
  dashboard: null,
  members: [],
  memberQuery: "",
  detail: null,
  plans: [],
  memberships: [],
  membershipFilter: "all",
  attendance: [],
  historyQuery: "",
  payments: [],
  paymentQuery: "",
  users: [],
  modal: null,
  checkinResult: null,
  lookupQuery: "",
  seen: {},
  charts: []
};

const NAV = [
  ["dashboard", "Dashboard", "M3 13h8V3H3v10zm10 8h8V11h-8v10zM3 21h8v-6H3v6zm10-18v6h8V3h-8z"],
  ["members", "Members", "M16 11a4 4 0 1 0-8 0 4 4 0 0 0 8 0zM4 20a6 6 0 0 1 16 0"],
  ["plans", "Plans", "M4 5h16v3H4zm0 5h10v3H4zm0 5h16v3H4z"],
  ["memberships", "Memberships", "M4 7h16v12H4zM8 7V5h8v2"],
  ["attendance", "Attendance", "M12 8v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z"],
  ["payments", "Payments", "M3 7h18v10H3zM3 11h18M7 15h4"]
];

const TITLES = {
  dashboard: "Dashboard",
  members: "Members",
  plans: "Plans",
  memberships: "Memberships",
  attendance: "Attendance",
  payments: "Payments",
  admin: "Admin panel"
};

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[char]));
}

function money(amount) {
  try {
    return new Intl.NumberFormat("en-EG", { style: "currency", currency: "EGP" }).format(Number(amount) || 0);
  } catch {
    return `EGP ${Number(amount || 0).toFixed(2)}`;
  }
}

function localDateInput() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function when(value) {
  if (!value) return "";
  return new Date(value).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function initials(member) {
  return `${member.firstName?.[0] || ""}${member.lastName?.[0] || ""}`.toUpperCase();
}

function daysUntil(date) {
  const end = new Date(`${date}T00:00:00`);
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  return Math.round((end - start) / 86400000);
}

function badge(status) {
  const label = status || "none";
  return `<span class="badge ${esc(label)}">${esc(label)}</span>`;
}

function methodLabel(method) {
  return { face: "Face", pin: "PIN", lookup: "Staff lookup", code: "Member code" }[method] || method;
}

function toast(message, kind) {
  const el = document.getElementById("toast");
  el.hidden = false;
  el.className = `toast ${kind || ""}`;
  el.textContent = message;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.hidden = true; }, 3200);
}

function field(label, control, full) {
  return `<label class="field ${full ? "full" : ""}"><span>${label}</span>${control}</label>`;
}

function options(pairs, current) {
  return pairs.map(([value, label]) => `<option value="${esc(value)}" ${String(value) === String(current) ? "selected" : ""}>${esc(label)}</option>`).join("");
}

function icon(path) {
  return `<svg viewBox="0 0 24 24"><path d="${path}"></path></svg>`;
}

function signOut() {
  api.setToken("");
  state.user = null;
  state.detail = null;
  state.modal = null;
  state.page = "dashboard";
  state.auth?.signOut().catch(() => {});
  render();
}

async function load(page) {
  const jobs = [];
  if (page === "dashboard") jobs.push(api.get("/api/dashboard").then((data) => { state.dashboard = data; }));
  if (page === "members" || page === "attendance" || page === "payments" || page === "memberships") {
    jobs.push(api.get("/api/members").then((data) => { state.members = data; }));
  }
  if (page === "plans" || page === "members" || page === "memberships" || page === "attendance" || page === "payments") {
    jobs.push(api.get("/api/plans").then((data) => { state.plans = data; }));
  }
  if (page === "memberships" || page === "payments") jobs.push(api.get("/api/memberships").then((data) => { state.memberships = data; }));
  if (page === "attendance") {
    jobs.push(api.get("/api/attendance").then((data) => { state.attendance = data; }));
  }
  if (page === "payments") jobs.push(api.get("/api/payments").then((data) => { state.payments = data; }));
  if (page === "admin") {
    jobs.push(api.get("/api/users").then((data) => { state.users = data; }));
    jobs.push(api.get("/api/settings").then((data) => {
      state.settings = data;
    }));
  }
  await Promise.all(jobs);
}

function systemOff() {
  return state.settings?.systemEnabled === false;
}

async function show(page) {
  if (state.user && systemOff() && state.user.role !== "admin") {
    render();
    return;
  }
  if (page === "admin" && state.user.role !== "admin") page = "dashboard";
  state.page = page;
  state.modal = null;
  state.detail = null;
  const firstVisit = !state.seen[page];
  state.loading = firstVisit;
  render();
  const before = pageStamp();
  try {
    await load(page);
  } catch (error) {
    state.loading = false;
    if (error.status === 401) return signOut();
    if (error.status === 423 && state.user?.role !== "admin") {
      state.settings = { ...(state.settings || {}), systemEnabled: false, disabledComment: error.data?.comment || error.message };
      render();
      return;
    }
    toast(error.message, "bad");
  }
  state.seen[page] = true;
  state.loading = false;
  if (firstVisit || before !== pageStamp()) render();
  else paintChrome();
}

async function refresh() {
  const detailId = state.detail?.member?.id;
  state.modal = null;
  try {
    await load(state.page);
    if (detailId) state.detail = await api.get(`/api/members/${detailId}`);
  } catch (error) {
    if (error.status === 401) return signOut();
    if (detailId) state.detail = null;
    toast(error.message, "bad");
  }
  render();
}

function logoStage(compact) {
  return `
    <div class="logo-stage ${compact ? "compact" : ""}">
      <span class="orbit"></span>
      <span class="orbit orbit-b"></span>
      <span class="orbit orbit-c"></span>
      <img class="${compact ? "brand-logo" : "hero-logo"}" src="assets/golds-gym-logo.png" alt="Gold's Gym">
    </div>`;
}

function atmosphere() {
  return `<div class="atmosphere" aria-hidden="true"><span></span><span></span><span></span></div>`;
}

function imageLink(value) {
  const url = String(value || "").trim();
  return /^https:\/\/\S+$/i.test(url) ? url : "";
}

function memberAvatar(member) {
  if (member?.photo) return `<img class="avatar photo" src="${esc(member.photo)}" alt="">`;
  return `<span class="avatar">${esc(initials(member))}</span>`;
}

function loginView() {
  return `
    <main class="login">
      ${atmosphere()}
      <section class="hero">${logoStage()}</section>
      <section class="login-panel">
        <section class="login-card">
          <h2>Sign in</h2>
          <div class="stack">
            <p class="error-line">${esc(state.loginError)}</p>
            <button class="btn google" type="button" data-action="google-login">
              <svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3.1l5.7-5.7C34.2 6.1 29.4 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.2-.1-2.3-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 16 19 12 24 12c3.1 0 5.8 1.2 8 3.1l5.7-5.7C34.2 6.1 29.4 4 24 4 16.3 4 9.6 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 10-2 13.6-5.2l-6.3-5.3C29.3 35.3 26.8 36 24 36c-5.3 0-9.7-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-1.1 3.2-3.5 5.7-6.6 7.1l6.3 5.3C37.4 38.3 44 33 44 24c0-1.2-.1-2.3-.4-3.5z"/></svg>
              Google sign in
            </button>
          </div>
        </section>
      </section>
    </main>`;
}

function lockedView() {
  const comment = state.settings?.disabledComment || "The desk is turned off.";
  return `
    <main class="login">
      ${atmosphere()}
      <section class="hero">${logoStage()}</section>
      <section class="login-panel">
        <section class="login-card">
          <h2>System disabled</h2>
          <p class="lock-comment">${esc(comment)}</p>
          <button class="btn ghost" type="button" data-action="logout">Sign out</button>
        </section>
      </section>
    </main>`;
}

function shell(content) {
  if (state.page === "admin") return adminShell(content);
  const title = TITLES[state.page];
  const links = NAV
    .map(([id, label, path]) => `<button type="button" class="${state.page === id ? "on" : ""}" data-action="goto" data-page="${id}">${icon(path)}${label}</button>`)
    .join("");
  return `
    <div class="app ${state.navOpen ? "menu-open" : ""}">
      <aside class="sidebar ${state.navOpen ? "open" : ""}">
        <div class="brand">${logoStage(true)}</div>
        <nav class="nav">${links}</nav>
      </aside>
      <section class="main">
        ${atmosphere()}
        <header class="topbar">
          <div style="display:flex;gap:12px;align-items:center">
            <button class="menu-btn" type="button" data-action="toggle-nav" aria-label="Open menu">${icon("M4 7h16M4 12h16M4 17h16")}</button>
            <div><h1>${title}</h1></div>
          </div>
          <div class="top-actions">
            <div class="who-mini"><strong>${esc(state.user.name)}</strong><span>${esc(state.user.role)}</span></div>
            <button class="btn ghost small" type="button" data-action="logout">Sign out</button>
          </div>
        </header>
        <div id="view" class="content">${content}</div>
      </section>
    </div>
    ${state.detail ? drawer() : ""}
    ${state.modal ? modal() : ""}`;
}

function adminShell(content) {
  return `
    <div class="app admin-app ${state.navOpen ? "menu-open" : ""}">
      <aside class="sidebar ${state.navOpen ? "open" : ""}">
        <div class="brand">${logoStage(true)}</div>
        <p class="admin-mark">Admin panel</p>
        <nav class="nav">
          <button type="button" data-action="goto" data-page="dashboard">${icon("M3 13h8V3H3v10zm10 8h8V11h-8v10zM3 21h8v-6H3v6zm10-18v6h8V3h-8z")}Back to desk</button>
        </nav>
      </aside>
      <section class="main">
        ${atmosphere()}
        <header class="topbar">
          <div style="display:flex;gap:12px;align-items:center">
            <button class="menu-btn" type="button" data-action="toggle-nav" aria-label="Open menu">${icon("M4 7h16M4 12h16M4 17h16")}</button>
            <div><h1>Admin panel</h1></div>
          </div>
          <div class="top-actions">
            <div class="who-mini"><strong>${esc(state.user.name)}</strong><span>Administrator</span></div>
            <button class="btn ghost small" type="button" data-action="logout">Sign out</button>
          </div>
        </header>
        <div id="view" class="content">${content}</div>
      </section>
    </div>
    ${state.modal ? modal() : ""}`;
}

function memberRows() {
  const q = state.memberQuery.trim().toLowerCase();
  const rows = state.members.filter((member) => `${member.firstName} ${member.lastName} ${member.code} ${member.phone} ${member.email}`.toLowerCase().includes(q));
  if (!rows.length) return `<tr><td colspan="5" class="empty">No members match that search.</td></tr>`;
  return rows.map((member) => {
    const membership = member.membership;
    const status = member.status === "inactive" ? "inactive" : (membership?.status || "none");
    return `<tr class="clickable" data-action="open-member" data-id="${esc(member.id)}">
      <td><div class="who">${memberAvatar(member)}<span><strong>${esc(member.firstName)} ${esc(member.lastName)}</strong><small>${esc(member.email || member.phone)}</small></span></div></td>
      <td>${esc(member.code)}</td>
      <td>${esc(member.phone)}</td>
      <td>${esc(membership?.planName || "—")}<small class="subline">${membership ? esc(membership.expiryDate) : "No plan"}</small></td>
      <td>${badge(status)}</td>
    </tr>`;
  }).join("");
}

function membersPage() {
  return `
    <div class="toolbar">
      <input id="member-search" class="search" placeholder="Search name, phone, or code" value="${esc(state.memberQuery)}">
      <button class="btn" type="button" data-action="open-modal" data-modal="member">Add member</button>
    </div>
    <section class="card table-wrap">
      <table>
        <thead><tr><th>Member</th><th>Code</th><th>Phone</th><th>Membership</th><th>Status</th></tr></thead>
        <tbody id="member-rows">${memberRows()}</tbody>
      </table>
    </section>`;
}

function planCards() {
  return state.plans.map((plan) => `
    <article class="card plan">
      <div class="toolbar"><h2>${esc(plan.name)}</h2>${plan.active ? badge("active") : badge("inactive")}</div>
      <div class="price">${money(plan.price)}</div>
      <p class="muted">${plan.durationDays} days${plan.description ? ` · ${esc(plan.description)}` : ""}</p>
      <p class="perks">${plan.sessions || 0} sessions · Spa ${plan.spa || 0} · InBody ${plan.inBody || 0}</p>
      <div class="inline-actions">
        <button class="btn ghost small" type="button" data-action="edit-plan" data-id="${esc(plan.id)}">Edit</button>
        <button class="btn danger small" type="button" data-action="ask-delete" data-url="/api/plans/${esc(plan.id)}" data-title="Delete plan" data-message="Delete ${esc(plan.name)}? Assigned plans cannot be removed." data-toast="Plan deleted.">Delete</button>
      </div>
    </article>`).join("");
}

function membershipRows() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const rows = state.memberships.filter((row) => {
    if (state.membershipFilter === "all") return true;
    if (state.membershipFilter === "expiring") return row.status === "active" && daysUntil(row.expiryDate) <= 7;
    return row.status === state.membershipFilter;
  });
  if (!rows.length) return `<tr><td colspan="6" class="empty">No memberships in this view.</td></tr>`;
  return rows.map((row) => `
    <tr>
      <td><strong>${esc(row.member.firstName)} ${esc(row.member.lastName)}</strong><small class="subline">${esc(row.member.code)}</small></td>
      <td>${esc(row.planName)}</td>
      <td>${esc(row.startDate)}</td>
      <td>${esc(row.expiryDate)}</td>
      <td>${badge(row.status === "active" && daysUntil(row.expiryDate) <= 7 ? "expiring" : row.status)}</td>
      <td>${row.status === "cancelled" ? "" : `<button class="btn danger small" type="button" data-action="ask-delete" data-url="/api/memberships/${esc(row.id)}" data-title="Cancel membership" data-message="Cancel this membership for ${esc(row.member.firstName)}?" data-toast="Membership cancelled.">Cancel</button>`}</td>
    </tr>`).join("");
}

function plansPage() {
  return `
    <div class="toolbar"><h2>Plans</h2><button class="btn" type="button" data-action="open-modal" data-modal="plan">New plan</button></div>
    <div class="plan-grid">${state.plans.length ? planCards() : `<p class="empty">No plans yet.</p>`}</div>`;
}

function membershipsPage() {
  const filters = ["all", "active", "expiring", "expired", "cancelled"];
  return `
    <div class="toolbar">
      <div class="chips">${filters.map((filter) => `<button type="button" class="${state.membershipFilter === filter ? "on" : ""}" data-action="filter-memberships" data-filter="${filter}">${filter}</button>`).join("")}</div>
      <button class="btn" type="button" data-action="open-modal" data-modal="membership">Assign membership</button>
    </div>
    <section class="card table-wrap">
      <table>
        <thead><tr><th>Member</th><th>Plan</th><th>Start</th><th>Expiry</th><th>Status</th><th></th></tr></thead>
        <tbody id="membership-rows">${membershipRows()}</tbody>
      </table>
    </section>`;
}

function checkinStage() {
  const result = state.checkinResult;
  const member = result?.member;
  if (!member) {
    return `<div class="checkin-profile idle"><span class="ask-mark">?</span>${result?.message ? `<p>${esc(result.message)}</p>` : ""}</div>`;
  }
  const membership = result.membership;
  const photo = member.photo
    ? `<img class="stage-photo" src="${esc(member.photo)}" alt="${esc(member.firstName)} ${esc(member.lastName)}">`
    : `<span class="stage-photo initials">${esc(initials(member))}</span>`;
  const status = membership?.status || member.status || result.result;
  return `<div class="checkin-profile arrive">
    ${photo}
    <h2>${esc(member.firstName)} ${esc(member.lastName)}</h2>
    <p class="code">${esc(member.code || "")}</p>
    ${badge(status)}
    <p class="code">${esc(membership?.planName || "No plan")}</p>
    <div class="stage-facts">
      <article><span>Plan ends</span><strong>${esc(membership?.expiryDate || "—")}</strong></article>
      <article><span>Last visit</span><strong>${result.lastVisit ? esc(when(result.lastVisit)) : "No earlier visit"}</strong></article>
    </div>
    ${membership?.id ? `<form class="sessions-edit" data-action="save-sessions">
      <span>Sessions left</span>
      <input type="hidden" name="membershipId" value="${esc(membership.id)}">
      <input name="sessionsRemaining" type="number" min="0" value="${esc(membership.sessionsRemaining ?? 0)}">
      <button class="btn small" type="submit">Save</button>
    </form>` : ""}
    <p>${esc(result.message || "")}</p>
  </div>`;
}

function historyRows() {
  const q = state.historyQuery.trim().toLowerCase();
  const rows = state.attendance.filter((row) => `${row.memberName} ${row.memberCode} ${row.method}`.toLowerCase().includes(q));
  if (!rows.length) return `<tr><td colspan="5" class="empty">No attendance records.</td></tr>`;
  return rows.map((row) => `
    <tr>
      <td><strong>${esc(row.memberName)}</strong><small class="subline">${esc(row.memberCode)}</small></td>
      <td>${esc(when(row.checkInAt))}</td>
      <td>${esc(methodLabel(row.method))}</td>
      <td>${esc(row.recordedByName)}</td>
      <td><button class="btn danger small" type="button" data-action="ask-delete" data-url="/api/attendance/${esc(row.id)}" data-title="Remove check-in" data-message="Remove this attendance record?" data-toast="Check-in removed.">Remove</button></td>
    </tr>`).join("");
}

function lookupResults() {
  const q = state.lookupQuery.trim().toLowerCase();
  if (!q) return "";
  const rows = state.members.filter((member) => `${member.firstName} ${member.lastName} ${member.code} ${member.phone} ${member.email}`.toLowerCase().includes(q)).slice(0, 6);
  if (!rows.length) return `<p class="empty">No member found.</p>`;
  return rows.map((member) => `<button type="button" data-action="checkin-member" data-id="${esc(member.id)}"><span><strong>${esc(member.firstName)} ${esc(member.lastName)}</strong><small class="subline">${esc(member.code)} · ${esc(member.membership?.planName || "No plan")}</small></span><span class="badge">${esc(member.membership?.status || member.status)}</span></button>`).join("");
}

function attendancePage() {
  return `
    <div class="attendance-search">
      <input id="lookup-search" class="search" placeholder="Search name, code, phone, or email" value="${esc(state.lookupQuery)}">
      <div class="lookup-results" id="lookup-results">${lookupResults()}</div>
    </div>
    <div class="checkin-layout">
      <section class="card stack checkin-desk">
        <div>
          <h2>Member check-in</h2>
          <p class="muted">Check in a member using their code, 4-digit PIN, or quick search above.</p>
        </div>
        <form class="checkin-form" data-action="checkin-code">
          ${field("Member code", `<input name="code" placeholder="e.g. GG-1" required>`)}
          <button class="btn" type="submit">Check in by code</button>
        </form>
        <form class="checkin-form" data-action="checkin-pin">
          ${field("4-digit PIN", `<input name="pin" inputmode="numeric" minlength="4" maxlength="4" pattern="[0-9]{4}" placeholder="e.g. 4821" required>`)}
          <button class="btn" type="submit">Check in by PIN</button>
        </form>
      </section>
      <section class="card checkin-stage" id="checkin-stage">${checkinStage()}</section>
    </div>
    <section class="card table-wrap">
      <div class="toolbar"><h2>History</h2><input id="history-search" class="search" placeholder="Search history" value="${esc(state.historyQuery)}"></div>
      <table>
        <thead><tr><th>Member</th><th>When</th><th>Method</th><th>Recorded by</th><th></th></tr></thead>
        <tbody id="history-body">${historyRows()}</tbody>
      </table>
    </section>`;
}

function paymentRows() {
  const q = state.paymentQuery.trim().toLowerCase();
  const rows = state.payments.filter((row) => `${row.memberName} ${row.memberCode} ${row.method} ${row.planName}`.toLowerCase().includes(q));
  if (!rows.length) return `<tr><td colspan="6" class="empty">No payments yet.</td></tr>`;
  return rows.map((row) => `
    <tr>
      <td><strong>${esc(row.memberName)}</strong><small class="subline">${esc(row.memberCode)}</small></td>
      <td>${money(row.amount)}</td>
      <td>${esc(row.method)}</td>
      <td>${esc(when(row.paidAt))}</td>
      <td>${esc(row.planName || row.notes || "")}</td>
      <td><button class="btn danger small" type="button" data-action="ask-delete" data-url="/api/payments/${esc(row.id)}" data-title="Delete payment" data-message="Delete this payment record?" data-toast="Payment deleted.">Delete</button></td>
    </tr>`).join("");
}

function paymentsPage() {
  const memberOptions = state.members.map((member) => [member.id, `${member.firstName} ${member.lastName} (${member.code})`]);
  const monthTotal = state.payments.reduce((sum, row) => {
    const paid = new Date(row.paidAt);
    const now = new Date();
    return paid.getMonth() === now.getMonth() && paid.getFullYear() === now.getFullYear() ? sum + Number(row.amount) : sum;
  }, 0);
  return `
    <div class="split">
      <form class="card stack" data-action="save-payment">
        <h2>Record payment</h2>
        <div class="form-grid">
          ${field("Player", `<select name="memberId" required>${options([["", "Choose player"], ...memberOptions], "")}</select>`, true)}
          ${field("Plan", `<select name="planId" required>${options([["", "Choose plan"], ...state.plans.filter((plan) => plan.active).map((plan) => [plan.id, `${plan.name} · ${money(plan.price)}`])], "")}</select>`, true)}
          ${field("Amount", `<input name="amount" type="number" min="0.01" step="0.01" required>`)}
          ${field("Method", `<select name="method">${options([["cash", "Cash"], ["card", "Card"], ["transfer", "Transfer"]], "cash")}</select>`)}
          ${field("Date", `<input name="paidAt" type="date" value="${localDateInput()}">`)}
          ${field("Notes", `<input name="notes" placeholder="Monthly renewal">`, true)}
        </div>
        <button class="btn" type="submit">Save payment</button>
      </form>
      <article class="stat"><span>Recorded this month</span><strong>${money(monthTotal)}</strong></article>
    </div>
    <section class="card table-wrap">
      <div class="toolbar"><h2>Payment history</h2><input id="payment-search" class="search" placeholder="Search payments" value="${esc(state.paymentQuery)}"></div>
      <table>
        <thead><tr><th>Member</th><th>Amount</th><th>Method</th><th>Date</th><th>Related</th><th></th></tr></thead>
        <tbody id="payment-rows">${paymentRows()}</tbody>
      </table>
    </section>`;
}

function dashboardPage() {
  const cards = state.dashboard?.cards || {};
  const recent = state.dashboard?.recentAttendance || [];
  const expiring = state.dashboard?.expiring || [];
  return `
    <section class="stats">
      <article class="stat"><span>Members</span><strong data-count="${cards.members || 0}">0</strong></article>
      <article class="stat"><span>Active memberships</span><strong data-count="${cards.activeMemberships || 0}">0</strong></article>
      <article class="stat"><span>Check-ins today</span><strong data-count="${cards.todayCheckIns || 0}">0</strong></article>
      <article class="stat"><span>Payments this month</span><strong data-count="${cards.monthRevenue || 0}" data-money="1">0</strong></article>
    </section>
    <section class="split">
      <article class="card"><h2>Attendance, last 14 days</h2><canvas id="chart-attendance" height="120"></canvas></article>
      <article class="card"><h2>Membership status</h2><canvas id="chart-membership" height="160"></canvas></article>
    </section>
    <section class="split">
      <article class="card">
        <h2>Latest check-ins</h2>
        <div class="list">${recent.length ? recent.map((row) => `<article><span><strong>${esc(row.memberName)}</strong><small class="subline">${esc(when(row.checkInAt))} · ${esc(methodLabel(row.method))}</small></span>${badge("active")}</article>`).join("") : `<p class="empty">No check-ins yet.</p>`}</div>
      </article>
      <article class="card">
        <h2>Expiring within 7 days</h2>
        <div class="list">${expiring.length ? expiring.map((row) => `<article><span><strong>${esc(row.member.firstName)} ${esc(row.member.lastName)}</strong><small class="subline">${esc(row.planName)} · ${esc(row.expiryDate)}</small></span>${badge("expiring")}</article>`).join("") : `<p class="empty">No memberships are about to expire.</p>`}</div>
        <h2 style="margin-top:18px">Payments by method</h2>
        <canvas id="chart-payments" height="120"></canvas>
      </article>
    </section>`;
}

function adminPage() {
  const settings = state.settings || {};
  const enabled = settings.systemEnabled !== false;
  const staffRows = state.users.length ? state.users.map((user) => `<tr>
          <td>${esc(user.name)}</td><td>${esc(user.email)}</td><td>${esc(user.role)}</td><td><span class="badge ${String(user.id).startsWith("staff_") ? "review" : "active"}">${String(user.id).startsWith("staff_") ? "Waiting" : "Signed in"}</span></td>
          <td class="inline-actions">
            <button class="btn ghost small" type="button" data-action="edit-user" data-id="${esc(user.id)}">Edit</button>
            ${user.id === state.user.id ? "" : `<button class="btn danger small" type="button" data-action="ask-delete" data-url="/api/users/${esc(user.id)}" data-title="Remove staff" data-message="Remove ${esc(user.email)} from sign-in?" data-toast="Staff email removed.">Delete</button>`}
          </td>
        </tr>`).join("") : `<tr><td colspan="5" class="empty">No staff emails yet.</td></tr>`;
  return `
    <form class="card stack" data-action="save-system">
      <div class="toolbar">
        <h2>System</h2>
        <span class="badge ${enabled ? "active" : "inactive"}">${enabled ? "Enabled" : "Disabled"}</span>
      </div>
      <label class="check"><input name="systemEnabled" type="checkbox" ${enabled ? "checked" : ""}> Enable the system</label>
      ${field("Comment", `<textarea name="disabledComment" placeholder="Why is the system disabled?">${esc(settings.disabledComment || "")}</textarea>`, true)}
      <p class="muted">Staff see this comment while the system is disabled. You can still open this panel.</p>
      <button class="btn" type="submit">Save system</button>
    </form>
    <section class="card table-wrap">
      <div class="toolbar"><h2>Staff who can sign in</h2></div>
      <form class="staff-add" data-action="add-staff">
        <input name="email" type="email" required placeholder="name@email.com" aria-label="Staff email">
        <select name="role" aria-label="Role">${options([["reception", "Reception"], ["admin", "Administrator"]], "reception")}</select>
        <button class="btn" type="submit">Add email</button>
      </form>
      <table>
        <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th></th></tr></thead>
        <tbody>${staffRows}</tbody>
      </table>
    </section>
    <form class="card stack" data-action="save-settings">
      <h2>System settings</h2>
      <div class="form-grid">
        ${field("Gym name", `<input name="gymName" value="${esc(settings.gymName || "")}">`)}
        ${field("Currency", `<input value="EGP" disabled>`)}
        <label class="check full"><input name="allowDuplicateDailyCheckIn" type="checkbox" ${settings.allowDuplicateDailyCheckIn ? "checked" : ""}> Allow more than one check-in per member each day</label>
      </div>
      <button class="btn" type="submit">Save settings</button>
    </form>`;
}

function pageContent() {
  if (state.loading) return `<div class="loading-bar"></div><p class="empty">Loading</p>`;
  if (state.page === "plans") return plansPage();
  if (state.page === "members") return membersPage();
  if (state.page === "memberships") return membershipsPage();
  if (state.page === "attendance") return attendancePage();
  if (state.page === "payments") return paymentsPage();
  if (state.page === "admin") return adminPage();
  return dashboardPage();
}

function drawer() {
  const member = state.detail.member;
  const membership = (state.detail.memberships || []).find((row) => row.status === "active") || state.detail.memberships?.[0];
  return `
    <div class="drawer-backdrop" data-action="close-detail">
      <aside class="drawer">
        <div class="toolbar">
          <div class="who">${memberAvatar(member)}<span><h2>${esc(member.firstName)} ${esc(member.lastName)}</h2><small>${esc(member.code)}</small>${/^https?:\/\//i.test(member.photo || "") ? `<a class="photo-link" href="${esc(member.photo)}" target="_blank" rel="noopener">Open photo</a>` : ""}</span></div>
          <button class="btn ghost small" type="button" data-action="close-detail">Close</button>
        </div>
        <p>${badge(member.status)}</p>
        <div class="list">
          <article><span>Phone</span><strong>${esc(member.phone)}</strong></article>
          <article><span>Email</span><strong>${esc(member.email || "—")}</strong></article>
          <article><span>PIN</span><span class="inline-actions"><strong>${esc(member.pin || "—")}</strong><button class="btn ghost small" type="button" data-action="reset-pin" data-id="${esc(member.id)}">Reset PIN</button></span></article>
          <article><span>Membership</span><strong>${membership ? `${esc(membership.planName)} · ends ${esc(membership.expiryDate)}` : "None"}</strong></article>
          <article><span>Sessions left</span>${membership ? `<form class="sessions-edit" data-action="save-sessions"><input type="hidden" name="membershipId" value="${esc(membership.id)}"><input name="sessionsRemaining" type="number" min="0" value="${esc(membership.sessionsRemaining ?? 0)}"><button class="btn small" type="submit">Save</button></form>` : `<strong>—</strong>`}</article>
        </div>
        <div class="inline-actions" style="margin:14px 0">
          <button class="btn small" type="button" data-action="edit-member">Edit</button>
          <button class="btn ghost small" type="button" data-action="open-modal" data-modal="membership" data-member="${esc(member.id)}">Assign plan</button>
          <button class="btn danger small" type="button" data-action="ask-delete" data-url="/api/members/${esc(member.id)}" data-title="Delete member" data-message="Delete ${esc(member.firstName)} ${esc(member.lastName)} and their records?" data-toast="Member deleted.">Delete</button>
        </div>
        <h3 style="margin-top:18px">Recent visits</h3>
        <div class="list">${state.detail.attendance.length ? state.detail.attendance.slice(0, 6).map((row) => `<article><span>${esc(when(row.checkInAt))}</span><span>${esc(methodLabel(row.method))}</span></article>`).join("") : `<p class="empty">No visits yet.</p>`}</div>
        ${member.notes ? `<p class="muted">${esc(member.notes)}</p>` : ""}
      </aside>
    </div>`;
}

function memberForm() {
  const member = state.modal.member || {};
  return `<form data-action="save-member">
    <input type="hidden" name="id" value="${esc(member.id || "")}">
    <div class="form-grid">
      ${field("First name", `<input name="firstName" required value="${esc(member.firstName || "")}">`)}
      ${field("Last name", `<input name="lastName" required value="${esc(member.lastName || "")}">`)}
      ${field("Phone", `<input name="phone" required inputmode="numeric" minlength="11" maxlength="11" pattern="[0-9]{11}" title="Phone number must be 11 digits" value="${esc(member.phone || "")}">`)}
      ${field("Email", `<input name="email" type="email" value="${esc(member.email || "")}">`)}
      ${field("Gender", `<select name="gender">${options([["", "—"], ["Female", "Female"], ["Male", "Male"]], member.gender || "")}</select>`)}
      ${field("Date of birth", `<input name="dateOfBirth" type="date" value="${esc(member.dateOfBirth || "")}">`)}
      ${field("Status", `<select name="status">${options([["active", "Active"], ["inactive", "Inactive"]], member.status || "active")}</select>`)}
      ${member.id ? "" : field("Plan", `<select name="planId" required>${options([["", "Choose plan"], ...state.plans.filter((plan) => plan.active !== false).map((plan) => [plan.id, `${plan.name} · ${money(plan.price)}`])], "")}</select>`, true)}
      ${field("Notes", `<textarea name="notes">${esc(member.notes || "")}</textarea>`, true)}
      <div class="field full pfp-field">
        <span>Profile photo (optional)</span>
        <img id="pfp-preview" class="pfp" alt="" src="${esc(member.photo || "")}" ${member.photo ? "" : "hidden"}>
        <input id="member-photo" type="file" accept="image/*">
      </div>
      <input type="hidden" name="photo" value="${esc(member.photo || "")}">
    </div>
    <div class="modal-actions" style="margin-top:16px"><button class="btn ghost" type="button" data-action="close-modal">Cancel</button><button class="btn" type="submit">Save member</button></div>
  </form>`;
}

function planForm() {
  const plan = state.modal.plan || {};
  return `<form data-action="save-plan">
    <input type="hidden" name="id" value="${esc(plan.id || "")}">
    <div class="form-grid">
      ${field("Name", `<input name="name" required value="${esc(plan.name || "")}">`, true)}
      ${field("Duration in days", `<input name="durationDays" type="number" min="1" required value="${esc(plan.durationDays || 30)}">`)}
      ${field("Price", `<input name="price" type="number" min="0" step="0.01" required value="${esc(plan.price || 0)}">`)}
      ${field("Sessions", `<input name="sessions" type="number" min="0" value="${esc(plan.sessions || 0)}">`)}
      ${field("Spa", `<input name="spa" type="number" min="0" value="${esc(plan.spa || 0)}">`)}
      ${field("InBody", `<input name="inBody" type="number" min="0" value="${esc(plan.inBody || 0)}">`)}
      ${field("Description", `<input name="description" value="${esc(plan.description || "")}">`, true)}
      <label class="check full"><input name="active" type="checkbox" ${plan.active === false ? "" : "checked"}> Plan is available</label>
    </div>
    <div class="modal-actions" style="margin-top:16px"><button class="btn ghost" type="button" data-action="close-modal">Cancel</button><button class="btn" type="submit">Save plan</button></div>
  </form>`;
}

function membershipForm() {
  const members = state.members.map((member) => [member.id, `${member.firstName} ${member.lastName}`]);
  const plans = state.plans.filter((plan) => plan.active).map((plan) => [plan.id, `${plan.name} · ${money(plan.price)}`]);
  return `<form data-action="save-membership">
    <div class="form-grid">
      ${field("Member", `<select name="memberId" required>${options(members, state.modal.memberId || "")}</select>`, true)}
      ${field("Plan", `<select name="planId" required>${options(plans, "")}</select>`, true)}
      ${field("Start date", `<input name="startDate" type="date" required value="${localDateInput()}">`)}
      ${field("Payment method", `<select name="method">${options([["cash", "Cash"], ["card", "Card"], ["transfer", "Transfer"]], "cash")}</select>`)}
      <label class="check full"><input name="recordPayment" type="checkbox" checked> Record the plan price as a payment</label>
    </div>
    <div class="modal-actions" style="margin-top:16px"><button class="btn ghost" type="button" data-action="close-modal">Cancel</button><button class="btn" type="submit">Assign</button></div>
  </form>`;
}

function userForm() {
  const user = state.modal.user || {};
  return `<form data-action="save-user">
    <input type="hidden" name="id" value="${esc(user.id || "")}">
    <div class="form-grid">
      ${field("Name", `<input name="name" required value="${esc(user.name || "")}">`, true)}
      ${field("Email", `<input name="email" type="email" required value="${esc(user.email || "")}">`, true)}
      ${field("Role", `<select name="role">${options([["reception", "Reception"], ["admin", "Administrator"]], user.role || "reception")}</select>`)}
    </div>
    <div class="modal-actions" style="margin-top:16px"><button class="btn ghost" type="button" data-action="close-modal">Cancel</button><button class="btn" type="submit">Save account</button></div>
  </form>`;
}

function modal() {
  const modalState = state.modal;
  const titles = {
    member: modalState.member?.id ? "Edit member" : "New member",
    plan: modalState.plan?.id ? "Edit plan" : "New plan",
    membership: "Assign membership",
    user: "Edit staff email",
    confirm: modalState.title
  };
  const bodies = {
    member: memberForm(),
    plan: planForm(),
    membership: membershipForm(),
    user: userForm(),
    confirm: `<p>${esc(modalState.message)}</p><div class="modal-actions"><button class="btn ghost" type="button" data-action="close-modal">Back</button><button class="btn danger" type="button" data-action="confirm-delete">Confirm</button></div>`
  };
  return `
    <div class="modal-backdrop" data-action="close-modal">
      <div class="modal">
        <h2>${esc(titles[modalState.type] || "Dialog")}</h2>
        ${bodies[modalState.type] || ""}
      </div>
    </div>`;
}

function drawCharts() {
  const data = state.dashboard;
  if (!data || !window.Chart) return;
  state.charts.forEach((chart) => chart.destroy());
  state.charts = [];
  Chart.defaults.color = "#a8a294";
  Chart.defaults.borderColor = "rgba(255,255,255,0.08)";
  Chart.defaults.font.family = "Manrope, sans-serif";
  const common = { plugins: { legend: { labels: { boxWidth: 12 } } } };
  const attendance = document.getElementById("chart-attendance");
  const membership = document.getElementById("chart-membership");
  const payments = document.getElementById("chart-payments");
  if (attendance) {
    state.charts.push(new Chart(attendance, {
      type: "line",
      data: {
        labels: data.attendanceSeries.map((row) => row.date.slice(5)),
        datasets: [{
          data: data.attendanceSeries.map((row) => row.count),
          borderColor: "#f5c400",
          backgroundColor: "rgba(245,196,0,0.15)",
          fill: true,
          tension: 0.35,
          pointBackgroundColor: "#f5c400",
          pointRadius: 3
        }]
      },
      options: { ...common, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } }
    }));
  }
  if (membership) {
    state.charts.push(new Chart(membership, {
      type: "doughnut",
      data: {
        labels: ["Active", "Expired", "Cancelled"],
        datasets: [{ data: [data.membershipBreakdown.active, data.membershipBreakdown.expired, data.membershipBreakdown.cancelled], backgroundColor: ["#f5c400", "#ff6b61", "#3a3a3a"], borderWidth: 0 }]
      },
      options: { ...common, cutout: "64%" }
    }));
  }
  if (payments) {
    const methods = data.paymentsByMethod || {};
    state.charts.push(new Chart(payments, {
      type: "bar",
      data: {
        labels: ["Cash", "Card", "Transfer"],
        datasets: [{ data: [methods.cash || 0, methods.card || 0, methods.transfer || 0], backgroundColor: "#f5c400", borderRadius: 8 }]
      },
      options: { ...common, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true } } }
    }));
  }
}

function paint(id, html) {
  const el = document.getElementById(id);
  if (el) el.innerHTML = html;
}

function countUp() {
  document.querySelectorAll("[data-count]").forEach((el) => {
    const target = Number(el.dataset.count) || 0;
    el.textContent = el.dataset.money === "1" ? money(target) : String(Math.round(target));
  });
}

function contentHtml() {
  const banner = state.page !== "admin" && systemOff()
    ? `<div class="system-banner"><strong>System disabled.</strong> ${esc(state.settings.disabledComment || "")}</div>`
    : "";
  return banner + pageContent();
}

function shellMode() {
  if (!state.user) return "login";
  if (state.user.role !== "admin" && systemOff()) return "locked";
  return state.page === "admin" ? "admin" : "desk";
}

function pageStamp() {
  const page = state.page;
  if (page === "dashboard") {
    const data = state.dashboard || {};
    return `d:${data.activeMembers}:${data.todayCheckIns}:${data.revenueToday}:${(data.recentAttendance || []).length}`;
  }
  if (page === "members") return state.members.map((row) => `${row.id}:${row.status}:${row.membership?.status || ""}:${row.membership?.expiryDate || ""}`).join("|");
  if (page === "plans") return state.plans.map((row) => `${row.id}:${row.name}:${row.price}:${row.active}:${row.sessions || 0}:${row.spa || 0}:${row.inBody || 0}`).join("|");
  if (page === "memberships") return state.memberships.map((row) => `${row.id}:${row.status}:${row.expiryDate}`).join("|") + state.members.length + state.plans.length;
  if (page === "attendance") return `${state.attendance.map((row) => row.id).join("|")}:${state.members.length}`;
  if (page === "payments") return state.payments.map((row) => `${row.id}:${row.amount}:${row.method}`).join("|");
  if (page === "admin") return `${state.settings?.systemEnabled}:${state.settings?.disabledComment || ""}:${state.users.map((row) => `${row.id}:${row.role}:${row.active}`).join("|")}`;
  return page;
}

function paintChrome() {
  const root = document.getElementById("app");
  if (!root || root.dataset.mode !== shellMode()) return false;
  root.querySelectorAll(".nav button").forEach((button) => {
    button.classList.toggle("on", button.dataset.page === state.page);
  });
  root.querySelector(".sidebar")?.classList.toggle("open", Boolean(state.navOpen));
  root.querySelector(".app")?.classList.toggle("menu-open", Boolean(state.navOpen));
  const title = root.querySelector(".topbar h1");
  if (title && state.page !== "admin") title.textContent = TITLES[state.page] || "";
  return true;
}

function syncOverlays(root) {
  root.querySelector(".drawer-backdrop")?.remove();
  root.querySelector(".modal-backdrop")?.remove();
  if (state.detail && state.page !== "admin") root.insertAdjacentHTML("beforeend", drawer());
  if (state.modal) root.insertAdjacentHTML("beforeend", modal());
}

function render() {
  const root = document.getElementById("app");
  const mode = shellMode();
  const key = `${mode}|${state.page}|${state.loading ? 1 : 0}|${pageStamp()}`;
  const sameShell = root.dataset.mode === mode && (mode === "desk" || mode === "admin") && root.querySelector("#view");
  const sameView = sameShell && root.dataset.view === key;
  if (sameShell) {
    if (!sameView) {
      root.querySelector("#view").innerHTML = mode === "admin" ? pageContent() : contentHtml();
      root.dataset.view = key;
    }
    paintChrome();
    syncOverlays(root);
  } else {
    root.innerHTML = !state.user ? loginView() : mode === "locked" ? lockedView() : shell(mode === "admin" ? pageContent() : contentHtml());
    root.dataset.mode = mode;
    root.dataset.view = key;
  }
  if (!sameView && state.user && !state.loading && state.page === "dashboard" && mode === "desk") {
    drawCharts();
    countUp();
  }
}

async function handleResult(result) {
  state.checkinResult = result;
  if (result.result === "accepted") state.attendance = await api.get("/api/attendance");
  paint("checkin-stage", checkinStage());
  paint("history-body", historyRows());
}

async function uploadPhoto(_memberId, _name, value) {
  const current = String(value || "").trim();
  if (/^https?:\/\//i.test(current)) return current;
  if (!current.startsWith("data:image")) return "";
  const blob = await (await fetch(current)).blob();
  const form = new FormData();
  form.append("image", blob, "photo.jpg");
  const response = await fetch("https://api.imgbb.com/1/upload?key=27c889439813372c3ace89dc6d256816", { method: "POST", body: form });
  const payload = await response.json().catch(() => ({}));
  const link = payload.data?.image?.url || payload.data?.display_url || payload.data?.url || "";
  if (!payload.success || !/^https?:\/\//i.test(link)) {
    throw new Error(payload.error?.message || "Could not save the photo online.");
  }
  return link;
}

function readForm(form) {
  const data = Object.fromEntries(new FormData(form).entries());
  data.recordPayment = Boolean(form.recordPayment?.checked || form.elements.recordPayment?.checked);
  data.active = Boolean(form.elements.active?.checked);
  data.allowDuplicateDailyCheckIn = Boolean(form.elements.allowDuplicateDailyCheckIn?.checked);
  if (form.elements.systemEnabled) data.systemEnabled = Boolean(form.elements.systemEnabled.checked);
  return data;
}

async function onSubmit(event) {
  const form = event.target;
  const action = form.dataset.action;
  if (!action) return;
  event.preventDefault();
  const data = readForm(form);
  try {
    if (action === "save-member") {
      if (!/^\d{11}$/.test(String(data.phone || ""))) {
        toast("Phone number must be 11 digits.", "bad");
        return;
      }
      if (!data.id && !data.planId) {
        toast("Choose a plan.", "bad");
        return;
      }
      const body = {
        firstName: data.firstName,
        lastName: data.lastName,
        phone: data.phone,
        email: data.email,
        gender: data.gender,
        dateOfBirth: data.dateOfBirth,
        status: data.status,
        notes: data.notes,
        photo: ""
      };
      if (data.photo) {
        body.photo = await uploadPhoto(data.id || "signup", "photo", data.photo);
        body.imagebb = /^https?:\/\//i.test(body.photo) ? body.photo : "";
      }
      if (data.id) {
        await api.put(`/api/members/${data.id}`, body);
        toast("Member saved.");
      } else {
        const created = await api.post("/api/members", { ...body, planId: data.planId });
        try {
          await api.post("/api/memberships", { memberId: created.id, planId: data.planId, startDate: localDateInput(), method: "cash", recordPayment: true });
          toast("Member saved.");
        } catch (error) {
          await api.del(`/api/members/${created.id}`).catch(() => {});
          throw error;
        }
      }
      await refresh();
    }
    if (action === "save-sessions") {
      const left = Number(data.sessionsRemaining);
      if (!data.membershipId || !Number.isFinite(left) || left < 0) {
        toast("Enter how many sessions are left.", "bad");
        return;
      }
      const updated = await api.put(`/api/memberships/${data.membershipId}`, { sessionsRemaining: Math.round(left) });
      if (state.checkinResult?.membership?.id === data.membershipId) {
        state.checkinResult.membership = { ...state.checkinResult.membership, ...updated };
        paint("checkin-stage", checkinStage());
      }
      const listed = state.members.find((member) => member.membership?.id === data.membershipId);
      if (listed?.membership) listed.membership.sessionsRemaining = updated.sessionsRemaining;
      const openMembership = state.detail?.memberships?.find((row) => row.id === data.membershipId);
      if (openMembership) openMembership.sessionsRemaining = updated.sessionsRemaining;
      toast("Sessions left updated.");
      return;
    }
    if (action === "save-plan") {
      const body = { name: data.name, durationDays: Number(data.durationDays), price: Number(data.price), sessions: Number(data.sessions) || 0, spa: Number(data.spa) || 0, inBody: Number(data.inBody) || 0, description: data.description, active: data.active };
      if (data.id) await api.put(`/api/plans/${data.id}`, body);
      else await api.post("/api/plans", body);
      toast("Plan saved.");
      await refresh();
    }
    if (action === "save-membership") {
      await api.post("/api/memberships", { memberId: data.memberId, planId: data.planId, startDate: data.startDate, method: data.method, recordPayment: data.recordPayment });
      toast("Membership assigned.");
      await refresh();
    }
    if (action === "save-payment") {
      await api.post("/api/payments", { memberId: data.memberId, planId: data.planId, amount: Number(data.amount), method: data.method, paidAt: data.paidAt, notes: data.notes });
      toast("Payment recorded.");
      await refresh();
    }
    if (action === "add-staff") {
      await api.post("/api/users", { email: data.email, role: data.role });
      toast("Staff email added.");
      await refresh();
    }
    if (action === "save-user") {
      const body = { name: data.name, email: data.email, role: data.role, active: true };
      await api.put(`/api/users/${data.id}`, body);
      toast("Staff email updated.");
      await refresh();
    }
    if (action === "save-system") {
      if (!data.systemEnabled && !String(data.disabledComment || "").trim()) {
        toast("Add a comment explaining why the system is disabled.", "bad");
        return;
      }
      state.settings = await api.put("/api/settings", {
        systemEnabled: data.systemEnabled,
        disabledComment: data.disabledComment
      });
      toast(data.systemEnabled ? "System enabled." : "System disabled.");
      if (!data.systemEnabled) state.page = "admin";
      render();
    }
    if (action === "save-settings") {
      state.settings = await api.put("/api/settings", {
        gymName: data.gymName,
        allowDuplicateDailyCheckIn: data.allowDuplicateDailyCheckIn
      });
      toast("Settings saved.");
      render();
    }
    if (action === "checkin-pin") {
      await handleResult(await api.post("/api/checkin", { method: "pin", pin: data.pin }));
      form.reset();
    }
    if (action === "checkin-code") {
      await handleResult(await api.post("/api/checkin", { method: "code", code: data.code }));
      form.reset();
    }
  } catch (error) {
    if (error.status === 401) return signOut();
    if (error.status === 423) {
      state.settings = { ...(state.settings || {}), systemEnabled: false, disabledComment: error.data?.comment || error.message };
      render();
      return;
    }
    toast(error.message, "bad");
  }
}

async function onClick(event) {
  const el = event.target.closest("[data-action]");
  if (!el) return;
  const action = el.dataset.action;
  if ((action === "close-modal" || action === "close-detail") && event.target !== el) return;
  try {
    if (action === "toggle-nav") {
      state.navOpen = !state.navOpen;
      document.querySelector(".sidebar")?.classList.toggle("open", state.navOpen);
      document.querySelector(".app")?.classList.toggle("menu-open", state.navOpen);
      return;
    }
    if (action === "goto") return show(el.dataset.page);
    if (action === "google-login") {
      state.loginError = "";
      if (!state.auth) {
        state.loginError = "Sign-in is not available right now.";
        render();
        return;
      }
      const provider = new firebase.auth.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      try {
        await state.auth.signInWithPopup(provider);
      } catch (error) {
        if (error?.code === "auth/popup-blocked") {
          await state.auth.signInWithRedirect(provider);
          return;
        }
        if (error?.code === "auth/popup-closed-by-user" || error?.code === "auth/cancelled-popup-request") return;
        state.loginError = "Google sign-in did not finish.";
        render();
      }
      return;
    }
    if (action === "logout") return signOut();
    if (action === "close-modal") {
      state.modal = null;
      render();
      return;
    }
    if (action === "close-detail") {
      state.detail = null;
      render();
      return;
    }
    if (action === "open-member") {
      state.detail = await api.get(`/api/members/${el.dataset.id}`);
      render();
      return;
    }
    if (action === "open-modal") {
      state.modal = { type: el.dataset.modal, memberId: el.dataset.member || state.detail?.member?.id };
      render();
      return;
    }
    if (action === "edit-member") {
      state.modal = { type: "member", member: state.detail.member };
      render();
      return;
    }
    if (action === "edit-plan") {
      state.modal = { type: "plan", plan: state.plans.find((plan) => plan.id === el.dataset.id) };
      render();
      return;
    }
    if (action === "edit-user") {
      state.modal = { type: "user", user: state.users.find((user) => user.id === el.dataset.id) };
      render();
      return;
    }
    if (action === "ask-delete") {
      state.modal = { type: "confirm", title: el.dataset.title, message: el.dataset.message, url: el.dataset.url, done: el.dataset.toast };
      render();
      return;
    }
    if (action === "confirm-delete") {
      await api.del(state.modal.url);
      const removingOpenMember = state.detail && state.modal.url === `/api/members/${state.detail.member.id}`;
      if (removingOpenMember) state.detail = null;
      toast(state.modal.done || "Removed.");
      await refresh();
      return;
    }
    if (action === "filter-memberships") {
      state.membershipFilter = el.dataset.filter;
      document.querySelectorAll("[data-action='filter-memberships']").forEach((button) => button.classList.toggle("on", button === el));
      paint("membership-rows", membershipRows());
      return;
    }
    if (action === "clear-result") {
      state.checkinResult = null;
      paint("checkin-stage", checkinStage());
      return;
    }
    if (action === "checkin-member") {
      await handleResult(await api.post("/api/checkin", { method: "lookup", memberId: el.dataset.id }));
      return;
    }
    if (action === "reset-pin") {
      const res = await api.post(`/api/members/${el.dataset.id}/pin/reset`);
      if (state.detail?.member?.id === el.dataset.id) state.detail.member.pin = res.pin;
      toast(`New PIN: ${res.pin}`);
      render();
      return;
    }
  } catch (error) {
    if (error.status === 401) return signOut();
    toast(error.message, "bad");
  }
}

function onInput(event) {
  const el = event.target;
  if (el.id === "member-search") {
    state.memberQuery = el.value;
    paint("member-rows", memberRows());
  }
  if (el.id === "history-search") {
    state.historyQuery = el.value;
    paint("history-body", historyRows());
  }
  if (el.id === "lookup-search") {
    state.lookupQuery = el.value;
    paint("lookup-results", lookupResults());
  }
  if (el.id === "payment-search") {
    state.paymentQuery = el.value;
    paint("payment-rows", paymentRows());
  }
  if (el.name === "phone" && el.form?.dataset.action === "save-member") {
    el.value = el.value.replace(/\D/g, "").slice(0, 11);
  }
  if (el.name === "planId" && el.form?.dataset.action === "save-payment") {
    const plan = state.plans.find((item) => item.id === el.value);
    if (plan && el.form.amount) el.form.amount.value = plan.price;
  }
  if (el.id === "pfp-url") {
    const preview = document.getElementById("pfp-preview");
    const link = imageLink(el.value);
    if (preview && link) {
      preview.src = link;
      preview.hidden = false;
    }
  }
  if (el.id === "member-photo" && el.files?.[0]) {
    const file = el.files[0];
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, 960 / Math.max(image.width, image.height));
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
      const picture = canvas.toDataURL("image/jpeg", 0.72);
      if (el.form?.photo) el.form.photo.value = picture;
      const urlField = document.getElementById("pfp-url");
      if (urlField) urlField.value = "";
      const preview = document.getElementById("pfp-preview");
      if (preview) {
        preview.src = picture;
        preview.hidden = false;
      }
      URL.revokeObjectURL(image.src);
    };
    image.src = URL.createObjectURL(file);
  }
}

async function bootFirebase() {
  let config = null;
  try {
    const response = await fetch("/api/firebase-config");
    if (response.ok) config = await response.json();
  } catch { config = null; }
  if (!config?.configured) {
    config = {
      configured: true,
      apiKey: "AIzaSyCTld44sizuyqTOspz51dbJkRV19_UUpK8",
      authDomain: "golds-gym-desk-app.firebaseapp.com",
      projectId: "golds-gym-desk-app",
      storageBucket: "golds-gym-desk-app.firebasestorage.app",
      messagingSenderId: "117579077605",
      appId: "1:117579077605:web:7d7896da47a1136645010c"
    };
  }
  state.firebaseReady = Boolean(config.configured && window.firebase);
  if (!state.firebaseReady) return;
  const { configured, ...firebaseConfig } = config;
  if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
  state.auth = firebase.auth();
  window.gymAuth = state.auth;
}

function adminEntryRequested() {
  if (window.GYM_ADMIN_ENTRY) return true;
  const path = String(location.pathname || "").replace(/\\/g, "/");
  return /(?:^|\/)admin\.html$/i.test(path);
}

let authUid = "";

async function init() {
  document.body.addEventListener("submit", onSubmit);
  document.body.addEventListener("click", onClick);
  document.body.addEventListener("input", onInput);
  localStorage.removeItem("gg_token");
  api.setToken("");
  await bootFirebase();
  if (state.auth) {
    state.auth.onAuthStateChanged(async (user) => {
      if (!user) {
        authUid = "";
        state.user = null;
        render();
        return;
      }
      const opening = authUid !== user.uid;
      authUid = user.uid;
      if (opening && adminEntryRequested()) state.page = "admin";
      try {
        const me = await api.get("/api/auth/me");
        if (!me || !me.user) throw new Error("Sign in did not finish.");
        state.loginError = "";
        state.user = me.user;
        state.settings = me.settings;
        if (systemOff() && me.user.role !== "admin") {
          state.page = "dashboard";
          render();
          return;
        }
        let page = state.page || "dashboard";
        if (systemOff() && me.user.role === "admin") page = "admin";
        else if (opening && adminEntryRequested()) page = me.user.role === "admin" ? "admin" : "dashboard";
        await show(page);
      } catch (error) {
        state.loginError = error.message || "This email is not allowed to sign in.";
        state.user = null;
        await state.auth.signOut().catch(() => {});
        render();
      }
    });
    return;
  }
  render();
}

init();
