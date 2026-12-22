const path = require("path");
const express = require("express");
const store = require("./store");
const firebase = require("./firebase");

const PORT = Number(process.env.PORT || 3000);
const ROOT = path.join(__dirname, "..");

function text(value, max) {
  return String(value ?? "").trim().slice(0, max);
}

function publicUser(user) {
  if (!user) return null;
  return { id: user.id, name: user.name, email: user.email, role: user.role, active: user.active };
}

function publicMember(member) {
  if (!member) return null;
  const { pin, faceCapture, faceDescriptor, faceDescriptors, ...rest } = member;
  return { ...rest, hasPin: Boolean(pin) };
}

function planById(db, planId) {
  return db.plans.find((plan) => plan.id === planId) || null;
}

function memberById(db, memberId) {
  return db.members.find((member) => member.id === memberId) || null;
}

function userById(db, userId) {
  return db.users.find((user) => user.id === userId) || null;
}

function emailOf(value) {
  return String(value || "").trim().toLowerCase();
}

function membershipsFor(db, memberId) {
  return db.memberships
    .filter((row) => row.memberId === memberId)
    .map((row) => store.presentMembership(row))
    .sort((a, b) => b.expiryDate.localeCompare(a.expiryDate));
}

function currentMembership(db, memberId) {
  const rows = membershipsFor(db, memberId).filter((row) => row.status !== "cancelled");
  return rows.find((row) => row.status === "active") || rows[0] || null;
}

function withPlan(db, membership) {
  if (!membership) return null;
  const plan = planById(db, membership.planId);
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

function checkedInToday(db, memberId) {
  const today = store.todayISO();
  return db.attendance.find((row) => row.memberId === memberId && store.localDay(row.checkInAt) === today) || null;
}

function imagebbLink(value) {
  const raw = String(value || "").trim();
  return /^https?:\/\//i.test(raw) ? raw.slice(0, 2000) : "";
}

function nextCode(db) {
  const used = new Set(db.members.map((member) => Number(String(member.code || "").replace(/\D/g, "")) || 0));
  let number = 1;
  while (used.has(number)) number += 1;
  return `GG-${number}`;
}

function presentAttendance(db, row) {
  const member = memberById(db, row.memberId);
  const staff = userById(db, row.recordedBy);
  return {
    ...row,
    memberName: member ? `${member.firstName} ${member.lastName}` : "Removed member",
    memberCode: member ? member.code : "",
    recordedByName: staff ? staff.name : "Staff"
  };
}

async function requireAuth(req, res, next) {
  try {
    if (!firebase.configured()) return res.status(503).json({ error: "Firebase is not configured.", configured: false });
    const idToken = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    const identity = await firebase.verify(idToken);
    const db = await firebase.load(idToken);
    const email = emailOf(identity.email);
    let user = db.users.find((item) => item.id === identity.uid);
    if (!user && email) user = db.users.find((item) => emailOf(item.email) === email);
    if (!user && db.users.length === 0 && email) {
      user = {
        id: identity.uid,
        name: identity.name || email.split("@")[0] || "Owner",
        email,
        role: "admin",
        active: true
      };
      db.users.push(user);
      await firebase.save(db);
    } else if (user && user.id !== identity.uid) {
      db.users = db.users.filter((item) => item.id !== user.id);
      user = {
        ...user,
        id: identity.uid,
        email: email || emailOf(user.email),
        name: identity.name || user.name,
        active: user.active !== false
      };
      db.users.push(user);
      await firebase.save(db);
    }
    if (!user || user.active === false) return res.status(403).json({ error: "This email is not allowed to sign in." });
    const deskOff = db.settings.systemEnabled === false;
    if (deskOff && user.role !== "admin" && req.path !== "/api/auth/me") {
      return res.status(423).json({
        error: db.settings.disabledComment || "The system is disabled.",
        disabled: true,
        comment: db.settings.disabledComment || ""
      });
    }
    req.user = user;
    req.db = db;
    next();
  } catch (error) {
    res.status(error.status || 401).json({ error: error.status === 403 ? error.message : "Sign in required." });
  }
}

function requireAdmin(req, res, next) {
  if (req.user.role !== "admin") return res.status(403).json({ error: "Administrator access required." });
  next();
}

async function commitCheckIn(db, member, method, confidence, user) {
  const membership = withPlan(db, currentMembership(db, member.id));
  const lastVisit = latestVisit(db.attendance, member.id)?.checkInAt || null;
  if (member.status !== "active") {
    return {
      status: 200,
      body: {
        result: "inactive",
        member: publicMember(member),
        membership,
        lastVisit,
        message: "This member account is inactive."
      }
    };
  }
  if (!membership || membership.status !== "active") {
    return {
      status: 200,
      body: {
        result: "expired",
        member: publicMember(member),
        membership,
        lastVisit,
        message: `${member.firstName} ${member.lastName} does not have an active membership.`
      }
    };
  }
  const existing = checkedInToday(db, member.id);
  if (existing && !db.settings.allowDuplicateDailyCheckIn) {
    return {
      status: 200,
      body: {
        result: "duplicate",
        member: publicMember(member),
        membership,
        lastVisit,
        attendance: presentAttendance(db, existing),
        message: `${member.firstName} ${member.lastName} is already checked in today.`
      }
    };
  }
  const raw = db.memberships.find((row) => row.id === membership.id);
  if (raw) {
    raw.sessionsRemaining = Math.max(0, sessionsLeft(raw, planById(db, raw.planId)) - 1);
    membership.sessionsRemaining = raw.sessionsRemaining;
  }
  const attendance = {
    id: store.id("att"),
    memberId: member.id,
    checkInAt: new Date().toISOString(),
    method,
    recordedBy: user.id
  };
  db.attendance.push(attendance);
  await firebase.save(db);
  return {
    status: 201,
    body: {
      result: "accepted",
      member: publicMember(member),
      membership,
      lastVisit,
      attendance: presentAttendance(db, attendance),
      message: `Welcome, ${member.firstName}. Check-in recorded.`
    }
  };
}

const app = express();
["get", "post", "put", "delete"].forEach((method) => {
  const original = app[method].bind(app);
  app[method] = (route, ...handlers) => original(route, ...handlers.map((handler) => (
    handler.length >= 4
      ? handler
      : (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next)
  )));
});
app.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
app.use(express.json({ limit: "8mb" }));
app.use(express.static(path.join(ROOT, "public")));

app.get("/api/firebase-config", (_req, res) => {
  res.json(firebase.publicConfig());
});

app.get("/api/auth/me", requireAuth, async (req, res) => {
  res.json({ user: publicUser(req.user), settings: req.db.settings });
});

app.get("/api/dashboard", requireAuth, async (req, res) => {
  const db = req.db;
  const today = store.todayISO();
  const now = new Date();
  const memberships = db.memberships.map((row) => store.presentMembership(row));
  const active = memberships.filter((row) => row.status === "active").length;
  const expired = memberships.filter((row) => row.status === "expired").length;
  const todayRows = db.attendance.filter((row) => store.localDay(row.checkInAt) === today);
  const monthRevenue = db.payments.reduce((sum, payment) => {
    const paid = new Date(payment.paidAt);
    return paid.getFullYear() === now.getFullYear() && paid.getMonth() === now.getMonth()
      ? sum + Number(payment.amount || 0)
      : sum;
  }, 0);

  const attendanceSeries = [];
  for (let offset = 13; offset >= 0; offset -= 1) {
    const date = store.addDays(today, -offset);
    attendanceSeries.push({
      date,
      count: db.attendance.filter((row) => store.localDay(row.checkInAt) === date).length
    });
  }

  const paymentsByMethod = { cash: 0, card: 0, transfer: 0 };
  db.payments.forEach((payment) => {
    const paid = new Date(payment.paidAt);
    if (paid.getFullYear() === now.getFullYear() && paid.getMonth() === now.getMonth()) {
      paymentsByMethod[payment.method] = (paymentsByMethod[payment.method] || 0) + Number(payment.amount || 0);
    }
  });

  const expiring = memberships
    .filter((row) => row.status === "active")
    .map((row) => ({ ...withPlan(db, row), member: publicMember(memberById(db, row.memberId)) }))
    .filter((row) => row.member && row.expiryDate <= store.addDays(today, 7))
    .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));

  res.json({
    cards: {
      members: db.members.length,
      activeMemberships: active,
      expiredMemberships: expired,
      todayCheckIns: todayRows.length,
      monthRevenue
    },
    attendanceSeries,
    membershipBreakdown: {
      active,
      expired,
      cancelled: memberships.filter((row) => row.status === "cancelled").length
    },
    paymentsByMethod,
    recentAttendance: db.attendance
      .slice()
      .sort((a, b) => b.checkInAt.localeCompare(a.checkInAt))
      .slice(0, 8)
      .map((row) => presentAttendance(db, row)),
    expiring
  });
});

app.get("/api/members", requireAuth, async (req, res) => {
  const q = text(req.query.q, 80).toLowerCase();
  const db = req.db;
  const rows = db.members
    .filter((member) => {
      const haystack = `${member.firstName} ${member.lastName} ${member.email} ${member.phone} ${member.code}`.toLowerCase();
      return !q || haystack.includes(q);
    })
    .sort((a, b) => a.firstName.localeCompare(b.firstName))
    .map((member) => ({
      ...publicMember(member),
      membership: withPlan(db, currentMembership(db, member.id))
    }));
  res.json(rows);
});

app.get("/api/members/:id", requireAuth, async (req, res) => {
  const db = req.db;
  const member = memberById(db, req.params.id);
  if (!member) return res.status(404).json({ error: "Member not found." });
  res.json({
    member: { ...publicMember(member), pin: member.pin },
    memberships: membershipsFor(db, member.id).map((row) => withPlan(db, row)),
    attendance: db.attendance
      .filter((row) => row.memberId === member.id)
      .sort((a, b) => b.checkInAt.localeCompare(a.checkInAt))
      .slice(0, 20)
      .map((row) => presentAttendance(db, row)),
    payments: db.payments
      .filter((row) => row.memberId === member.id)
      .sort((a, b) => b.paidAt.localeCompare(a.paidAt))
  });
});

app.post("/api/members", requireAuth, async (req, res) => {
  const db = req.db;
  const firstName = text(req.body.firstName, 60);
  const lastName = text(req.body.lastName, 60);
  const phone = text(req.body.phone, 40);
  const email = text(req.body.email, 120).toLowerCase();
  if (!firstName || !lastName || !phone) {
    return res.status(400).json({ error: "First name, last name, and phone are required." });
  }
  if (!/^\d{11}$/.test(phone)) return res.status(400).json({ error: "Phone number must be 11 digits." });
  const plan = planById(db, req.body.planId);
  if (!plan || plan.active === false) return res.status(400).json({ error: "Choose a plan." });
  if (email && db.members.some((member) => member.email.toLowerCase() === email)) {
    return res.status(409).json({ error: "A member with that email already exists." });
  }
  const memberId = store.id("mem");
  const now = new Date().toISOString();
  const photoUrl = imagebbLink(req.body.photo) || text(req.body.photo, 700000);
  const member = {
    id: memberId,
    code: nextCode(db),
    firstName,
    lastName,
    email,
    phone,
    gender: text(req.body.gender, 20),
    dateOfBirth: text(req.body.dateOfBirth, 10),
    status: req.body.status === "inactive" ? "inactive" : "active",
    pin: String(Math.floor(1000 + Math.random() * 9000)),
    notes: text(req.body.notes, 400),
    photo: photoUrl,
    imagebb: imagebbLink(req.body.imagebb) || imagebbLink(photoUrl),
    createdAt: now,
    updatedAt: now
  };
  db.members.push(member);
  try {
    await firebase.save(db);
  } catch (error) {
    db.members = db.members.filter((item) => item.id !== memberId);
    throw error;
  }
  res.status(201).json(publicMember(member));
});

app.put("/api/members/:id", requireAuth, async (req, res) => {
  const db = req.db;
  const member = memberById(db, req.params.id);
  if (!member) return res.status(404).json({ error: "Member not found." });
  const email = text(req.body.email, 120).toLowerCase();
  const phone = text(req.body.phone, 40);
  if (phone && !/^\d{11}$/.test(phone)) return res.status(400).json({ error: "Phone number must be 11 digits." });
  if (email && db.members.some((item) => item.id !== member.id && item.email.toLowerCase() === email)) {
    return res.status(409).json({ error: "A member with that email already exists." });
  }
  member.firstName = text(req.body.firstName, 60) || member.firstName;
  member.lastName = text(req.body.lastName, 60) || member.lastName;
  member.phone = phone || member.phone;
  member.email = email;
  member.gender = text(req.body.gender, 20);
  member.dateOfBirth = text(req.body.dateOfBirth, 10);
  member.status = req.body.status === "inactive" ? "inactive" : "active";
  member.notes = text(req.body.notes, 400);
  if ("photo" in req.body) member.photo = text(req.body.photo, 700000);
  if ("photo" in req.body || "imagebb" in req.body) member.imagebb = imagebbLink(req.body.imagebb) || imagebbLink(member.photo);
  member.updatedAt = new Date().toISOString();
  await firebase.save(db);
  res.json(publicMember(member));
});

app.delete("/api/members/:id", requireAuth, async (req, res) => {
  const db = req.db;
  const member = memberById(db, req.params.id);
  if (!member) return res.status(404).json({ error: "Member not found." });
  const memberId = member.id;
  db.members = db.members.filter((item) => item.id !== memberId);
  db.memberships = db.memberships.filter((item) => item.memberId !== memberId);
  db.attendance = db.attendance.filter((item) => item.memberId !== memberId);
  db.payments = db.payments.filter((item) => item.memberId !== memberId);
  await firebase.save(db);
  res.json({ ok: true });
});

app.post("/api/members/:id/pin/reset", requireAuth, async (req, res) => {
  const db = req.db;
  const member = memberById(db, req.params.id);
  if (!member) return res.status(404).json({ error: "Member not found." });
  const pin = String(Math.floor(1000 + Math.random() * 9000));
  member.pin = pin;
  member.updatedAt = new Date().toISOString();
  await firebase.save(db);
  res.json({ pin });
});

app.get("/api/plans", requireAuth, async (req, res) => {
  res.json(req.db.plans);
});

app.post("/api/plans", requireAuth, async (req, res) => {
  const name = text(req.body.name, 60);
  const durationDays = Number(req.body.durationDays);
  const price = Number(req.body.price);
  if (!name || !Number.isFinite(durationDays) || durationDays < 1 || !Number.isFinite(price) || price < 0) {
    return res.status(400).json({ error: "Name, duration, and price are required." });
  }
  const plan = {
    id: store.id("plan"),
    name,
    durationDays: Math.round(durationDays),
    price: Math.round(price * 100) / 100,
    description: text(req.body.description, 180),
    sessions: Math.max(0, Math.round(Number(req.body.sessions) || 0)),
    spa: Math.max(0, Math.round(Number(req.body.spa) || 0)),
    inBody: Math.max(0, Math.round(Number(req.body.inBody) || 0)),
    active: req.body.active !== false
  };
  req.db.plans.push(plan);
  await firebase.save(req.db);
  res.status(201).json(plan);
});

app.put("/api/plans/:id", requireAuth, async (req, res) => {
  const plan = planById(req.db, req.params.id);
  if (!plan) return res.status(404).json({ error: "Plan not found." });
  const durationDays = Number(req.body.durationDays);
  const price = Number(req.body.price);
  plan.name = text(req.body.name, 60) || plan.name;
  if (Number.isFinite(durationDays) && durationDays >= 1) plan.durationDays = Math.round(durationDays);
  if (Number.isFinite(price) && price >= 0) plan.price = Math.round(price * 100) / 100;
  plan.description = text(req.body.description, 180);
  plan.sessions = Math.max(0, Math.round(Number(req.body.sessions) || 0));
  plan.spa = Math.max(0, Math.round(Number(req.body.spa) || 0));
  plan.inBody = Math.max(0, Math.round(Number(req.body.inBody) || 0));
  plan.active = req.body.active !== false;
  await firebase.save(req.db);
  res.json(plan);
});

app.delete("/api/plans/:id", requireAuth, async (req, res) => {
  const used = req.db.memberships.some((row) => row.planId === req.params.id);
  if (used) return res.status(409).json({ error: "This plan is assigned to members and cannot be deleted." });
  req.db.plans = req.db.plans.filter((plan) => plan.id !== req.params.id);
  await firebase.save(req.db);
  res.json({ ok: true });
});

app.get("/api/memberships", requireAuth, async (req, res) => {
  const db = req.db;
  const rows = db.memberships
    .map((row) => ({ ...withPlan(db, store.presentMembership(row)), member: publicMember(memberById(db, row.memberId)) }))
    .filter((row) => row.member)
    .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
  res.json(rows);
});

app.post("/api/memberships", requireAuth, async (req, res) => {
  const db = req.db;
  const member = memberById(db, req.body.memberId);
  const plan = planById(db, req.body.planId);
  const startDate = text(req.body.startDate, 10) || store.todayISO();
  if (!member || !plan) return res.status(400).json({ error: "Choose a member and a plan." });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) return res.status(400).json({ error: "Start date is invalid." });
  db.memberships.forEach((row) => {
    const status = store.presentMembership(row).status;
    if (row.memberId === member.id && (status === "active" || status === "upcoming")) row.status = "cancelled";
  });
  const membership = {
    id: store.id("ms"),
    memberId: member.id,
    planId: plan.id,
    startDate,
    expiryDate: store.addDays(startDate, plan.durationDays - 1),
    status: "active",
    sessionsRemaining: Math.max(0, Math.round(Number(plan.sessions) || 0)),
    createdAt: new Date().toISOString()
  };
  db.memberships.push(membership);
  let payment = null;
  if (req.body.recordPayment) {
    const method = ["cash", "card", "transfer"].includes(req.body.method) ? req.body.method : "cash";
    payment = {
      id: store.id("pay"),
      memberId: member.id,
      membershipId: membership.id,
      amount: plan.price,
      method,
      paidAt: new Date().toISOString(),
      notes: `${plan.name} membership`,
      recordedBy: req.user.id
    };
    db.payments.push(payment);
  }
  await firebase.save(db);
  res.status(201).json({ membership: withPlan(db, store.presentMembership(membership)), payment });
});

app.put("/api/memberships/:id", requireAuth, async (req, res) => {
  const row = req.db.memberships.find((item) => item.id === req.params.id);
  if (!row) return res.status(404).json({ error: "Membership not found." });
  const left = Number(req.body.sessionsRemaining);
  if (!Number.isFinite(left) || left < 0) return res.status(400).json({ error: "Enter how many sessions are left." });
  row.sessionsRemaining = Math.round(left);
  await firebase.save(req.db);
  res.json(withPlan(req.db, store.presentMembership(row)));
});

app.delete("/api/memberships/:id", requireAuth, async (req, res) => {
  const row = req.db.memberships.find((item) => item.id === req.params.id);
  if (!row) return res.status(404).json({ error: "Membership not found." });
  row.status = "cancelled";
  await firebase.save(req.db);
  res.json(store.presentMembership(row));
});

app.get("/api/attendance", requireAuth, async (req, res) => {
  const rows = req.db.attendance
    .slice()
    .sort((a, b) => b.checkInAt.localeCompare(a.checkInAt))
    .map((row) => presentAttendance(req.db, row));
  res.json(rows);
});

app.delete("/api/attendance/:id", requireAuth, async (req, res) => {
  const before = req.db.attendance.length;
  req.db.attendance = req.db.attendance.filter((row) => row.id !== req.params.id);
  if (req.db.attendance.length === before) return res.status(404).json({ error: "Attendance record not found." });
  await firebase.save(req.db);
  res.json({ ok: true });
});

app.post("/api/checkin", requireAuth, async (req, res) => {
  const db = req.db;
  const method = text(req.body.method, 20);
  let member = null;
  if (method === "pin") {
    const pin = text(req.body.pin, 8);
    if (!/^\d{4}$/.test(pin)) return res.status(400).json({ error: "Enter the 4-digit PIN." });
    const matches = db.members.filter((item) => item.pin === pin);
    if (matches.length > 1) return res.status(409).json({ error: "That PIN matches more than one member. Use the member code." });
    member = matches[0];
    if (!member) return res.status(404).json({ error: "No member uses that PIN." });
  } else if (method === "lookup" || method === "code") {
    if (req.body.memberId) member = memberById(db, req.body.memberId);
    if (!member && req.body.code) {
      const code = text(req.body.code, 20).toLowerCase();
      member = db.members.find((item) => item.code.toLowerCase() === code);
    }
    if (!member) return res.status(404).json({ error: "Member not found." });
  } else {
    return res.status(400).json({ error: "Choose a check-in method." });
  }
  const outcome = await commitCheckIn(db, member, method === "code" ? "code" : method, null, req.user);
  res.status(outcome.status).json(outcome.body);
});

app.get("/api/payments", requireAuth, async (req, res) => {
  const db = req.db;
  const rows = db.payments
    .slice()
    .sort((a, b) => b.paidAt.localeCompare(a.paidAt))
    .map((payment) => {
      const member = memberById(db, payment.memberId);
      const membership = db.memberships.find((item) => item.id === payment.membershipId);
      const plan = membership ? planById(db, membership.planId) : null;
      return {
        ...payment,
        memberName: member ? `${member.firstName} ${member.lastName}` : "Removed member",
        memberCode: member ? member.code : "",
        planName: plan ? plan.name : ""
      };
    });
  res.json(rows);
});

app.post("/api/payments", requireAuth, async (req, res) => {
  const db = req.db;
  const member = memberById(db, req.body.memberId);
  const plan = planById(db, req.body.planId);
  const amount = Number(req.body.amount);
  const method = text(req.body.method, 20);
  if (!member) return res.status(400).json({ error: "Choose a player." });
  if (!plan) return res.status(400).json({ error: "Choose a plan." });
  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: "Enter a payment amount." });
  if (!["cash", "card", "transfer"].includes(method)) return res.status(400).json({ error: "Choose a payment method." });
  const paidAtInput = text(req.body.paidAt, 10) || store.todayISO();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidAtInput)) return res.status(400).json({ error: "Date is invalid." });
  db.memberships.forEach((row) => {
    const status = store.presentMembership(row).status;
    if (row.memberId === member.id && (status === "active" || status === "upcoming")) row.status = "cancelled";
  });
  const membership = {
    id: store.id("ms"),
    memberId: member.id,
    planId: plan.id,
    startDate: paidAtInput,
    expiryDate: store.addDays(paidAtInput, plan.durationDays - 1),
    status: "active",
    sessionsRemaining: Math.max(0, Math.round(Number(plan.sessions) || 0)),
    createdAt: new Date().toISOString()
  };
  db.memberships.push(membership);
  const payment = {
    id: store.id("pay"),
    memberId: member.id,
    membershipId: membership.id,
    planId: plan.id,
    amount: Math.round(amount * 100) / 100,
    method,
    paidAt: new Date(`${paidAtInput}T12:00:00`).toISOString(),
    notes: text(req.body.notes, 180) || plan.name,
    recordedBy: req.user.id
  };
  db.payments.push(payment);
  await firebase.save(db);
  res.status(201).json({ payment, membership: withPlan(db, store.presentMembership(membership)) });
});

app.delete("/api/payments/:id", requireAuth, async (req, res) => {
  const before = req.db.payments.length;
  req.db.payments = req.db.payments.filter((row) => row.id !== req.params.id);
  if (req.db.payments.length === before) return res.status(404).json({ error: "Payment not found." });
  await firebase.save(req.db);
  res.json({ ok: true });
});

app.get("/api/users", requireAuth, requireAdmin, async (req, res) => {
  res.json(req.db.users.map(publicUser));
});

app.post("/api/users", requireAuth, requireAdmin, async (req, res) => {
  const db = req.db;
  const email = emailOf(req.body.email);
  const role = req.body.role === "admin" ? "admin" : "reception";
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: "Enter the staff email address." });
  }
  if (db.users.some((user) => emailOf(user.email) === email)) {
    return res.status(409).json({ error: "That email is already allowed to sign in." });
  }
  const user = {
    id: store.id("staff"),
    name: text(req.body.name, 80) || email.split("@")[0],
    email,
    role,
    active: true
  };
  db.users.push(user);
  await firebase.save(db);
  res.status(201).json(publicUser(user));
});

app.put("/api/users/:id", requireAuth, requireAdmin, async (req, res) => {
  const user = userById(req.db, req.params.id);
  if (!user) return res.status(404).json({ error: "User not found." });
  const email = emailOf(req.body.email);
  if (req.db.users.some((item) => item.id !== user.id && emailOf(item.email) === email)) {
    return res.status(409).json({ error: "That email is already in use." });
  }
  if (user.id === req.user.id && req.body.active === false) {
    return res.status(400).json({ error: "You cannot deactivate your own account." });
  }
  user.name = text(req.body.name, 80) || user.name;
  user.email = email || user.email;
  user.role = req.body.role === "admin" ? "admin" : "reception";
  user.active = req.body.active !== false;
  await firebase.save(req.db);
  res.json(publicUser(user));
});

app.delete("/api/users/:id", requireAuth, requireAdmin, async (req, res) => {
  if (req.params.id === req.user.id) return res.status(400).json({ error: "You cannot delete your own account." });
  const before = req.db.users.length;
  req.db.users = req.db.users.filter((user) => user.id !== req.params.id);
  if (req.db.users.length === before) return res.status(404).json({ error: "User not found." });
  await firebase.save(req.db);
  res.json({ ok: true });
});

app.get("/api/settings", requireAuth, async (req, res) => {
  res.json({ ...req.db.settings });
});

app.put("/api/settings", requireAuth, requireAdmin, async (req, res) => {
  const settings = req.db.settings;
  settings.gymName = text(req.body.gymName, 80) || settings.gymName;
  settings.currency = "EGP";
  if ("allowDuplicateDailyCheckIn" in req.body) settings.allowDuplicateDailyCheckIn = Boolean(req.body.allowDuplicateDailyCheckIn);
  if ("systemEnabled" in req.body) settings.systemEnabled = Boolean(req.body.systemEnabled);
  if ("disabledComment" in req.body) settings.disabledComment = text(req.body.disabledComment, 400);
  if (settings.systemEnabled === false && !settings.disabledComment) {
    return res.status(400).json({ error: "Add a comment explaining why the system is disabled." });
  }
  await firebase.save(req.db);
  res.json(settings);
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  const status = error.status || 500;
  res.status(status).json({ error: status === 500 ? "Server error." : error.message });
});

app.get("/api/health", async (_req, res) => {
  res.json({ ok: true });
});

const server = app.listen(PORT, () => {
  console.log(`Gold's Gym system running at http://localhost:${PORT}`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
