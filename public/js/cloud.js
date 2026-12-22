window.gymCloud = {
  async request(path, options = {}) {
    const url = new URL(path, location.origin);
    const method = (options.method || "GET").toUpperCase();
    const body = options.body ? JSON.parse(options.body) : {};
    return route(method, url.pathname, body);
  }
};

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function text(value, max) {
  return String(value ?? "").trim().slice(0, max);
}

function emailOf(value) {
  return String(value || "").trim().toLowerCase();
}

function todayISO() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function addDays(value, days) {
  const [y, m, d] = String(value).slice(0, 10).split("-").map(Number);
  const date = new Date(y, (m || 1) - 1, d || 1);
  date.setDate(date.getDate() + days);
  return todayFrom(date);
}

function todayFrom(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function localDay(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value || "").slice(0, 10);
  return todayFrom(date);
}

function newId(prefix) {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return `${prefix}_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function membershipStatus(row, today = todayISO()) {
  if (!row || row.status === "cancelled") return "cancelled";
  if (row.startDate > today) return "upcoming";
  if (row.expiryDate < today) return "expired";
  return "active";
}

function presentMembership(row, today = todayISO()) {
  if (!row) return null;
  return { ...row, status: membershipStatus(row, today) };
}

function db() {
  return firebase.firestore();
}

const memory = new Map();
const flying = new Map();

async function rows(name) {
  const hit = memory.get(name);
  if (hit && Date.now() - hit.at < 300000) {
    return hit.rows.map((row) => ({ ...row }));
  }
  if (!flying.has(name)) {
    flying.set(name, db().collection(name).get().then((snap) => {
      const list = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
      memory.set(name, { at: Date.now(), rows: list });
      flying.delete(name);
      return list;
    }).catch((error) => {
      flying.delete(name);
      throw error;
    }));
  }
  const list = await flying.get(name);
  return list.map((row) => ({ ...row }));
}

async function put(name, id, data) {
  const copy = { ...data };
  delete copy.id;
  await db().collection(name).doc(id).set(copy);
  memory.clear();
}

async function remove(name, id) {
  await db().collection(name).doc(id).delete();
  memory.clear();
}

async function settings() {
  const hit = memory.get("settings");
  if (hit && Date.now() - hit.at < 300000) return { ...hit.value };
  const snap = await db().collection("settings").doc("default").get();
  const value = {
    gymName: "Gold's Gym",
    currency: "EGP",
    allowDuplicateDailyCheckIn: false,
    systemEnabled: true,
    disabledComment: "",
    ...(snap.exists ? snap.data() : {}),
    currency: "EGP"
  };
  memory.set("settings", { at: Date.now(), value });
  return { ...value };
}

function onlineLink(value) {
  const raw = String(value || "").trim();
  return /^https?:\/\//i.test(raw) ? raw.slice(0, 2000) : "";
}

function imagebbLink(value) {
  return onlineLink(value);
}

async function saveSettings(next) {
  const copy = { ...next };
  await db().collection("settings").doc("default").set(copy);
  memory.clear();
  return copy;
}

function publicUser(user) {
  if (!user) return null;
  return { id: user.id, name: user.name, email: user.email, role: user.role, active: user.active !== false };
}

function publicMember(member) {
  if (!member) return null;
  const copy = { ...member };
  delete copy.pin;
  delete copy.faceCapture;
  delete copy.faceDescriptor;
  delete copy.faceDescriptors;
  return { ...copy, hasPin: Boolean(member.pin) };
}

function planById(plans, id) {
  return plans.find((plan) => plan.id === id) || null;
}

function memberById(members, id) {
  return members.find((member) => member.id === id) || null;
}

function withPlan(plans, membership) {
  if (!membership) return null;
  const plan = planById(plans, membership.planId);
  return {
    ...membership,
    planName: plan ? plan.name : "Plan",
    price: plan ? plan.price : 0,
    sessions: plan ? Number(plan.sessions) || 0 : 0,
    spa: plan ? Number(plan.spa) || 0 : 0,
    inBody: plan ? Number(plan.inBody) || 0 : 0,
    sessionsRemaining: sessionsLeft(membership, plan)
  };
}

function sessionsLeft(row, plan) {
  if (row && row.sessionsRemaining != null && row.sessionsRemaining !== "") {
    const value = Number(row.sessionsRemaining);
    if (Number.isFinite(value)) return Math.max(0, Math.round(value));
  }
  return Math.max(0, Math.round(Number(plan?.sessions) || 0));
}

function latestVisit(rows, memberId) {
  return rows
    .filter((row) => row.memberId === memberId && row.checkInAt)
    .sort((a, b) => String(b.checkInAt).localeCompare(String(a.checkInAt)))[0] || null;
}

function currentMembership(memberships, memberId) {
  const rowsForMember = memberships
    .filter((row) => row.memberId === memberId)
    .map((row) => presentMembership(row))
    .filter((row) => row.status !== "cancelled")
    .sort((a, b) => b.expiryDate.localeCompare(a.expiryDate));
  return rowsForMember.find((row) => row.status === "active") || rowsForMember[0] || null;
}

function nextCode(members) {
  const used = new Set(members.map((member) => Number(String(member.code || "").replace(/\D/g, "")) || 0));
  let number = 1;
  while (used.has(number)) number += 1;
  return `GG-${number}`;
}

async function session() {
  const account = firebase.auth().currentUser;
  if (!account) fail(401, "Sign in required.");
  const email = emailOf(account.email);
  const users = await rows("users");
  let user = users.find((item) => item.id === account.uid) || users.find((item) => emailOf(item.email) === email);
  const ownerEmails = ["haidy.hsh.17@gmail.com", "omar8906mahmoud@gmail.com"];
  if (!user && (users.length === 0 || ownerEmails.includes(email))) {
    user = {
      id: account.uid,
      name: account.displayName || email.split("@")[0] || "Owner",
      email,
      role: "admin",
      active: true
    };
    await put("users", user.id, user);
  } else if (user && user.id !== account.uid) {
    await remove("users", user.id);
    user = {
      ...user,
      id: account.uid,
      email: email || emailOf(user.email),
      name: account.displayName || user.name,
      active: user.active !== false
    };
    await put("users", user.id, user);
  }
  if (ownerEmails.includes(email) && user && user.role !== "admin") {
    user.role = "admin";
    user.active = true;
    await put("users", user.id, user);
  }
  if (!user || user.active === false) fail(403, "This email is not allowed to sign in.");
  const prefs = await settings();
  return { account, user, users, settings: prefs };
}

async function guardDesk(user, prefs) {
  if (prefs.systemEnabled === false && user.role !== "admin") {
    const error = new Error(prefs.disabledComment || "The system is disabled.");
    error.status = 423;
    error.data = { disabled: true, comment: prefs.disabledComment || "" };
    throw error;
  }
}

async function commitCheckIn(member, method, confidence, user) {
  const [plans, memberships, attendance, prefs] = await Promise.all([
    rows("plans"), rows("memberships"), rows("attendance"), settings()
  ]);
  const membership = withPlan(plans, currentMembership(memberships, member.id));
  const lastVisit = latestVisit(attendance, member.id)?.checkInAt || null;
  if (member.status !== "active") {
    return {
      result: "inactive",
      member: publicMember(member),
      membership,
      lastVisit,
      message: "This member account is inactive."
    };
  }
  if (!membership || membership.status !== "active") {
    return {
      result: "expired",
      member: publicMember(member),
      membership,
      lastVisit,
      message: `${member.firstName} ${member.lastName} does not have an active membership.`
    };
  }
  const today = todayISO();
  const existing = attendance.find((row) => row.memberId === member.id && localDay(row.checkInAt) === today);
  if (existing && !prefs.allowDuplicateDailyCheckIn) {
    return {
      result: "duplicate",
      member: publicMember(member),
      membership,
      lastVisit,
      attendance: attendanceRow(existing, [member], []),
      message: `${member.firstName} ${member.lastName} is already checked in today.`
    };
  }
  const rawMembership = memberships.find((row) => row.id === membership.id);
  if (rawMembership) {
    const plan = planById(plans, rawMembership.planId);
    rawMembership.sessionsRemaining = Math.max(0, sessionsLeft(rawMembership, plan) - 1);
    membership.sessionsRemaining = rawMembership.sessionsRemaining;
    await put("memberships", rawMembership.id, rawMembership);
  }
  const record = {
    id: newId("att"),
    memberId: member.id,
    checkInAt: new Date().toISOString(),
    method,
    recordedBy: user.id
  };
  await put("attendance", record.id, record);
  return {
    result: "accepted",
    member: publicMember(member),
    membership,
    lastVisit,
    attendance: attendanceRow(record, [member], [user]),
    message: `Welcome, ${member.firstName}. Check-in recorded.`
  };
}

function attendanceRow(row, members, users) {
  const member = memberById(members, row.memberId);
  const staff = users.find((user) => user.id === row.recordedBy);
  return {
    ...row,
    memberName: member ? `${member.firstName} ${member.lastName}` : "Removed member",
    memberCode: member ? member.code : "",
    recordedByName: staff ? staff.name : "Staff"
  };
}

async function route(method, pathname, body) {
  if (pathname === "/api/health") return { ok: true };
  const { user, settings: prefs } = await session();
  if (pathname !== "/api/auth/me") await guardDesk(user, prefs);

  if (method === "GET" && pathname === "/api/auth/me") {
    return { user: publicUser(user), settings: prefs };
  }
  if (method === "GET" && pathname === "/api/settings") {
    return { ...prefs };
  }
  if (method === "PUT" && pathname === "/api/settings") {
    if (user.role !== "admin") fail(403, "Administrator access required.");
    const next = { ...prefs };
    if ("gymName" in body) next.gymName = text(body.gymName, 80) || next.gymName;
    if ("systemEnabled" in body) next.systemEnabled = Boolean(body.systemEnabled);
    if ("disabledComment" in body) next.disabledComment = text(body.disabledComment, 400);
    if ("allowDuplicateDailyCheckIn" in body) next.allowDuplicateDailyCheckIn = Boolean(body.allowDuplicateDailyCheckIn);
    next.currency = "EGP";
    if (next.systemEnabled === false && !next.disabledComment) fail(400, "Add a comment explaining why the system is disabled.");
    return saveSettings(next);
  }
  if (method === "GET" && pathname === "/api/dashboard") return dashboard();
  if (method === "GET" && pathname === "/api/members") return memberList();
  if (method === "POST" && pathname === "/api/members") return createMember(body);
  if (method === "GET" && pathname === "/api/plans") return rows("plans");
  if (method === "POST" && pathname === "/api/plans") return createPlan(body);
  if (method === "GET" && pathname === "/api/memberships") return membershipList();
  if (method === "POST" && pathname === "/api/memberships") return createMembership(body, user);
  if (method === "GET" && pathname === "/api/attendance") return attendanceList();
  if (method === "GET" && pathname === "/api/payments") return paymentList();
  if (method === "POST" && pathname === "/api/payments") return createPayment(body, user);
  if (method === "GET" && pathname === "/api/users") {
    if (user.role !== "admin") fail(403, "Administrator access required.");
    return (await rows("users")).map(publicUser);
  }
  if (method === "POST" && pathname === "/api/users") return createStaff(body, user);
  if (method === "POST" && pathname === "/api/checkin") return checkIn(body, user);

  const memberMatch = pathname.match(/^\/api\/members\/([^/]+)(?:\/(pin\/reset))?$/);
  if (memberMatch) return memberAction(method, decodeURIComponent(memberMatch[1]), memberMatch[2], body);
  const planMatch = pathname.match(/^\/api\/plans\/([^/]+)$/);
  if (planMatch) return planAction(method, decodeURIComponent(planMatch[1]), body);
  const membershipMatch = pathname.match(/^\/api\/memberships\/([^/]+)$/);
  if (membershipMatch && method === "PUT") return updateSessions(decodeURIComponent(membershipMatch[1]), body);
  if (membershipMatch && method === "DELETE") return cancelMembership(decodeURIComponent(membershipMatch[1]));
  const attendanceMatch = pathname.match(/^\/api\/attendance\/([^/]+)$/);
  if (attendanceMatch && method === "DELETE") return deleteDoc("attendance", decodeURIComponent(attendanceMatch[1]), "Attendance record not found.");
  const paymentMatch = pathname.match(/^\/api\/payments\/([^/]+)$/);
  if (paymentMatch && method === "DELETE") return deleteDoc("payments", decodeURIComponent(paymentMatch[1]), "Payment not found.");
  const userMatch = pathname.match(/^\/api\/users\/([^/]+)$/);
  if (userMatch) return staffAction(method, decodeURIComponent(userMatch[1]), body, user);
  fail(404, "Request failed.");
}

async function dashboard() {
  const [members, plans, memberships, attendance, payments, users] = await Promise.all([
    rows("members"), rows("plans"), rows("memberships"), rows("attendance"), rows("payments"), rows("users")
  ]);
  const today = todayISO();
  const now = new Date();
  const shown = memberships.map((row) => presentMembership(row));
  const active = shown.filter((row) => row.status === "active").length;
  const expired = shown.filter((row) => row.status === "expired").length;
  const monthRevenue = payments.reduce((sum, payment) => {
    const paid = new Date(payment.paidAt);
    return paid.getFullYear() === now.getFullYear() && paid.getMonth() === now.getMonth() ? sum + Number(payment.amount || 0) : sum;
  }, 0);
  const attendanceSeries = [];
  for (let offset = 13; offset >= 0; offset -= 1) {
    const date = addDays(today, -offset);
    attendanceSeries.push({ date, count: attendance.filter((row) => localDay(row.checkInAt) === date).length });
  }
  const paymentsByMethod = { cash: 0, card: 0, transfer: 0 };
  payments.forEach((payment) => {
    const paid = new Date(payment.paidAt);
    if (paid.getFullYear() === now.getFullYear() && paid.getMonth() === now.getMonth()) {
      paymentsByMethod[payment.method] = (paymentsByMethod[payment.method] || 0) + Number(payment.amount || 0);
    }
  });
  const expiring = shown
    .filter((row) => row.status === "active" && row.expiryDate <= addDays(today, 7))
    .map((row) => ({ ...withPlan(plans, row), member: publicMember(memberById(members, row.memberId)) }))
    .filter((row) => row.member)
    .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
  return {
    cards: {
      members: members.length,
      activeMemberships: active,
      expiredMemberships: expired,
      todayCheckIns: attendance.filter((row) => localDay(row.checkInAt) === today).length,
      monthRevenue
    },
    attendanceSeries,
    membershipBreakdown: { active, expired, cancelled: shown.filter((row) => row.status === "cancelled").length },
    paymentsByMethod,
    recentAttendance: attendance.slice().sort((a, b) => b.checkInAt.localeCompare(a.checkInAt)).slice(0, 8).map((row) => attendanceRow(row, members, users)),
    expiring
  };
}

async function memberList() {
  const [members, plans, memberships] = await Promise.all([rows("members"), rows("plans"), rows("memberships")]);
  return members
    .sort((a, b) => a.firstName.localeCompare(b.firstName))
    .map((member) => ({ ...publicMember(member), membership: withPlan(plans, currentMembership(memberships, member.id)) }));
}

async function memberDetail(id) {
  const [members, plans, memberships, attendance, payments, users] = await Promise.all([
    rows("members"), rows("plans"), rows("memberships"), rows("attendance"), rows("payments"), rows("users")
  ]);
  const member = memberById(members, id);
  if (!member) fail(404, "Member not found.");
  return {
    member: { ...publicMember(member), pin: member.pin },
    memberships: memberships.filter((row) => row.memberId === id).map((row) => withPlan(plans, presentMembership(row))).sort((a, b) => b.expiryDate.localeCompare(a.expiryDate)),
    attendance: attendance.filter((row) => row.memberId === id).sort((a, b) => b.checkInAt.localeCompare(a.checkInAt)).slice(0, 20).map((row) => attendanceRow(row, members, users)),
    payments: payments.filter((row) => row.memberId === id).sort((a, b) => b.paidAt.localeCompare(a.paidAt))
  };
}

async function createMember(body) {
  const members = await rows("members");
  const firstName = text(body.firstName, 60);
  const lastName = text(body.lastName, 60);
  const phone = text(body.phone, 40);
  const email = text(body.email, 120).toLowerCase();
  if (!firstName || !lastName || !phone) fail(400, "First name, last name, and phone are required.");
  if (!/^\d{11}$/.test(phone)) fail(400, "Phone number must be 11 digits.");
  const plans = await rows("plans");
  const plan = planById(plans, body.planId);
  if (!plan || plan.active === false) fail(400, "Choose a plan.");
  if (email && members.some((member) => emailOf(member.email) === email)) fail(409, "A member with that email already exists.");
  const now = new Date().toISOString();
  const photoUrl = onlineLink(body.photo) || text(body.photo, 700000);
  const member = {
    id: newId("mem"),
    code: nextCode(members),
    firstName,
    lastName,
    email,
    phone,
    gender: text(body.gender, 20),
    dateOfBirth: text(body.dateOfBirth, 10),
    status: body.status === "inactive" ? "inactive" : "active",
    pin: String(Math.floor(1000 + Math.random() * 9000)),
    notes: text(body.notes, 400),
    photo: photoUrl,
    imagebb: imagebbLink(body.imagebb) || imagebbLink(photoUrl),
    createdAt: now,
    updatedAt: now
  };
  await put("members", member.id, member);
  return publicMember(member);
}

async function updateMember(id, body) {
  const members = await rows("members");
  const member = memberById(members, id);
  if (!member) fail(404, "Member not found.");
  const email = text(body.email, 120).toLowerCase();
  if (email && members.some((item) => item.id !== id && emailOf(item.email) === email)) fail(409, "A member with that email already exists.");
  const phone = text(body.phone, 40);
  if (phone && !/^\d{11}$/.test(phone)) fail(400, "Phone number must be 11 digits.");
  member.firstName = text(body.firstName, 60) || member.firstName;
  member.lastName = text(body.lastName, 60) || member.lastName;
  member.phone = phone || member.phone;
  member.email = email;
  member.gender = text(body.gender, 20);
  member.dateOfBirth = text(body.dateOfBirth, 10);
  member.status = body.status === "inactive" ? "inactive" : "active";
  member.notes = text(body.notes, 400);
  if ("photo" in body) member.photo = text(body.photo, 700000);
  if ("photo" in body || "imagebb" in body) member.imagebb = imagebbLink(body.imagebb) || imagebbLink(member.photo);
  member.updatedAt = new Date().toISOString();
  await put("members", member.id, member);
  return publicMember(member);
}

async function memberAction(method, id, extra, body) {
  if (!extra && method === "GET") return memberDetail(id);
  if (!extra && method === "PUT") return updateMember(id, body);
  if (!extra && method === "DELETE") {
    const members = await rows("members");
    if (!memberById(members, id)) fail(404, "Member not found.");
    await remove("members", id);
    const [memberships, attendance, payments] = await Promise.all([rows("memberships"), rows("attendance"), rows("payments")]);
    await Promise.all([
      ...memberships.filter((row) => row.memberId === id).map((row) => remove("memberships", row.id)),
      ...attendance.filter((row) => row.memberId === id).map((row) => remove("attendance", row.id)),
      ...payments.filter((row) => row.memberId === id).map((row) => remove("payments", row.id))
    ]);
    return { ok: true };
  }
  if (extra === "pin/reset" && method === "POST") {
    const members = await rows("members");
    const member = memberById(members, id);
    if (!member) fail(404, "Member not found.");
    member.pin = String(Math.floor(1000 + Math.random() * 9000));
    member.updatedAt = new Date().toISOString();
    await put("members", member.id, member);
    return { pin: member.pin };
  }
  fail(404, "Request failed.");
}

async function createPlan(body) {
  const name = text(body.name, 60);
  const durationDays = Number(body.durationDays);
  const price = Number(body.price);
  if (!name || !Number.isFinite(durationDays) || durationDays < 1 || !Number.isFinite(price) || price < 0) {
    fail(400, "Name, duration, and price are required.");
  }
  const plan = {
    id: newId("plan"),
    name,
    durationDays: Math.round(durationDays),
    price: Math.round(price * 100) / 100,
    description: text(body.description, 180),
    sessions: Math.max(0, Math.round(Number(body.sessions) || 0)),
    spa: Math.max(0, Math.round(Number(body.spa) || 0)),
    inBody: Math.max(0, Math.round(Number(body.inBody) || 0)),
    active: body.active !== false
  };
  await put("plans", plan.id, plan);
  return plan;
}

async function planAction(method, id, body) {
  const plans = await rows("plans");
  const plan = planById(plans, id);
  if (method === "DELETE") {
    const memberships = await rows("memberships");
    if (memberships.some((row) => row.planId === id)) fail(409, "This plan is assigned to members and cannot be deleted.");
    if (!plan) fail(404, "Plan not found.");
    await remove("plans", id);
    return { ok: true };
  }
  if (!plan) fail(404, "Plan not found.");
  const durationDays = Number(body.durationDays);
  const price = Number(body.price);
  plan.name = text(body.name, 60) || plan.name;
  if (Number.isFinite(durationDays) && durationDays >= 1) plan.durationDays = Math.round(durationDays);
  if (Number.isFinite(price) && price >= 0) plan.price = Math.round(price * 100) / 100;
  plan.description = text(body.description, 180);
  plan.sessions = Math.max(0, Math.round(Number(body.sessions) || 0));
  plan.spa = Math.max(0, Math.round(Number(body.spa) || 0));
  plan.inBody = Math.max(0, Math.round(Number(body.inBody) || 0));
  plan.active = body.active !== false;
  await put("plans", plan.id, plan);
  return plan;
}

async function membershipList() {
  const [members, plans, memberships] = await Promise.all([rows("members"), rows("plans"), rows("memberships")]);
  return memberships
    .map((row) => ({ ...withPlan(plans, presentMembership(row)), member: publicMember(memberById(members, row.memberId)) }))
    .filter((row) => row.member)
    .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
}

async function createMembership(body, user) {
  const [members, plans, memberships] = await Promise.all([rows("members"), rows("plans"), rows("memberships")]);
  const member = memberById(members, body.memberId);
  const plan = planById(plans, body.planId);
  const startDate = text(body.startDate, 10) || todayISO();
  if (!member || !plan) fail(400, "Choose a member and a plan.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) fail(400, "Start date is invalid.");
  await Promise.all(memberships.filter((row) => {
    const status = presentMembership(row).status;
    return row.memberId === member.id && (status === "active" || status === "upcoming");
  }).map((row) => put("memberships", row.id, { ...row, status: "cancelled" })));
  const membership = {
    id: newId("ms"),
    memberId: member.id,
    planId: plan.id,
    startDate,
    expiryDate: addDays(startDate, plan.durationDays - 1),
    status: "active",
    sessionsRemaining: Math.max(0, Math.round(Number(plan.sessions) || 0)),
    createdAt: new Date().toISOString()
  };
  await put("memberships", membership.id, membership);
  let payment = null;
  if (body.recordPayment) {
    const method = ["cash", "card", "transfer"].includes(body.method) ? body.method : "cash";
    payment = {
      id: newId("pay"),
      memberId: member.id,
      membershipId: membership.id,
      planId: plan.id,
      amount: plan.price,
      method,
      paidAt: new Date().toISOString(),
      notes: `${plan.name} membership`,
      recordedBy: user.id
    };
    await put("payments", payment.id, payment);
  }
  return { membership: withPlan(plans, presentMembership(membership)), payment };
}

async function updateSessions(id, body) {
  const memberships = await rows("memberships");
  const plans = await rows("plans");
  const row = memberships.find((item) => item.id === id);
  if (!row) fail(404, "Membership not found.");
  const left = Number(body.sessionsRemaining);
  if (!Number.isFinite(left) || left < 0) fail(400, "Enter how many sessions are left.");
  row.sessionsRemaining = Math.round(left);
  await put("memberships", row.id, row);
  return withPlan(plans, presentMembership(row));
}

async function cancelMembership(id) {
  const memberships = await rows("memberships");
  const row = memberships.find((item) => item.id === id);
  if (!row) fail(404, "Membership not found.");
  row.status = "cancelled";
  await put("memberships", row.id, row);
  return presentMembership(row);
}

async function attendanceList() {
  const [attendance, members, users] = await Promise.all([rows("attendance"), rows("members"), rows("users")]);
  return attendance.slice().sort((a, b) => b.checkInAt.localeCompare(a.checkInAt)).map((row) => attendanceRow(row, members, users));
}

async function paymentList() {
  const [payments, members, plans, memberships] = await Promise.all([rows("payments"), rows("members"), rows("plans"), rows("memberships")]);
  return payments.slice().sort((a, b) => b.paidAt.localeCompare(a.paidAt)).map((payment) => {
    const member = memberById(members, payment.memberId);
    const membership = memberships.find((item) => item.id === payment.membershipId);
    const plan = membership ? planById(plans, membership.planId) : planById(plans, payment.planId);
    return {
      ...payment,
      memberName: member ? `${member.firstName} ${member.lastName}` : "Removed member",
      memberCode: member ? member.code : "",
      planName: plan ? plan.name : ""
    };
  });
}

async function createPayment(body, user) {
  const [members, plans, memberships] = await Promise.all([rows("members"), rows("plans"), rows("memberships")]);
  const member = memberById(members, body.memberId);
  const plan = planById(plans, body.planId);
  const amount = Number(body.amount);
  const method = text(body.method, 20);
  if (!member) fail(400, "Choose a player.");
  if (!plan) fail(400, "Choose a plan.");
  if (!Number.isFinite(amount) || amount <= 0) fail(400, "Enter a payment amount.");
  if (!["cash", "card", "transfer"].includes(method)) fail(400, "Choose a payment method.");
  const paidAtInput = text(body.paidAt, 10) || todayISO();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidAtInput)) fail(400, "Date is invalid.");
  await Promise.all(memberships.filter((row) => {
    const status = presentMembership(row).status;
    return row.memberId === member.id && (status === "active" || status === "upcoming");
  }).map((row) => put("memberships", row.id, { ...row, status: "cancelled" })));
  const membership = {
    id: newId("ms"),
    memberId: member.id,
    planId: plan.id,
    startDate: paidAtInput,
    expiryDate: addDays(paidAtInput, plan.durationDays - 1),
    status: "active",
    sessionsRemaining: Math.max(0, Math.round(Number(plan.sessions) || 0)),
    createdAt: new Date().toISOString()
  };
  const payment = {
    id: newId("pay"),
    memberId: member.id,
    membershipId: membership.id,
    planId: plan.id,
    amount: Math.round(amount * 100) / 100,
    method,
    paidAt: new Date(`${paidAtInput}T12:00:00`).toISOString(),
    notes: text(body.notes, 180) || plan.name,
    recordedBy: user.id
  };
  await put("memberships", membership.id, membership);
  await put("payments", payment.id, payment);
  return { payment, membership: withPlan(plans, presentMembership(membership)) };
}

async function createStaff(body, actor) {
  if (actor.role !== "admin") fail(403, "Administrator access required.");
  const users = await rows("users");
  const email = emailOf(body.email);
  const role = body.role === "admin" ? "admin" : "reception";
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, "Enter the staff email address.");
  if (users.some((item) => emailOf(item.email) === email)) fail(409, "That email is already allowed to sign in.");
  const staff = { id: newId("staff"), name: text(body.name, 80) || email.split("@")[0], email, role, active: true };
  await put("users", staff.id, staff);
  return publicUser(staff);
}

async function staffAction(method, id, body, actor) {
  if (actor.role !== "admin") fail(403, "Administrator access required.");
  const users = await rows("users");
  const staff = users.find((item) => item.id === id);
  if (method === "DELETE") {
    if (id === actor.id) fail(400, "You cannot delete your own account.");
    if (!staff) fail(404, "User not found.");
    await remove("users", id);
    return { ok: true };
  }
  if (!staff) fail(404, "User not found.");
  const email = emailOf(body.email);
  if (users.some((item) => item.id !== staff.id && emailOf(item.email) === email)) fail(409, "That email is already in use.");
  staff.name = text(body.name, 80) || staff.name;
  staff.email = email || staff.email;
  staff.role = body.role === "admin" ? "admin" : "reception";
  staff.active = body.active !== false;
  await put("users", staff.id, staff);
  return publicUser(staff);
}

async function checkIn(body, user) {
  const members = await rows("members");
  const method = text(body.method, 20);
  let member = null;
  if (method === "pin") {
    const pin = text(body.pin, 8);
    if (!/^\d{4}$/.test(pin)) fail(400, "Enter the 4-digit PIN.");
    const matches = members.filter((item) => item.pin === pin);
    if (matches.length > 1) fail(409, "That PIN matches more than one member. Use the member code.");
    member = matches[0];
    if (!member) fail(404, "No member uses that PIN.");
  } else if (method === "lookup" || method === "code") {
    if (body.memberId) member = memberById(members, body.memberId);
    if (!member && body.code) {
      const code = text(body.code, 20).toLowerCase();
      member = members.find((item) => String(item.code || "").toLowerCase() === code);
    }
    if (!member) fail(404, "Member not found.");
  } else fail(400, "Choose a check-in method.");
  return commitCheckIn(member, method === "code" ? "code" : method, null, user);
}

async function deleteDoc(name, id, missing) {
  const items = await rows(name);
  if (!items.some((item) => item.id === id)) fail(404, missing);
  await remove(name, id);
  return { ok: true };
}
