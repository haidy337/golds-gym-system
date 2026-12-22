const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.join(__dirname, "..");
const CONFIG_FILE = path.join(ROOT, "firebase-config.json");
const COLLECTIONS = ["users", "members", "plans", "memberships", "attendance", "payments"];

let certs = null;
let certsAt = 0;
let snapshot = null;
let snapshotAt = 0;
let snapshotLoad = null;

function readConfig() {
  let file = {};
  if (fs.existsSync(CONFIG_FILE)) {
    try { file = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")); } catch { file = {}; }
  }
  const config = {
    apiKey: process.env.FIREBASE_API_KEY || file.apiKey || "",
    authDomain: process.env.FIREBASE_AUTH_DOMAIN || file.authDomain || "",
    projectId: process.env.FIREBASE_PROJECT_ID || file.projectId || "",
    storageBucket: process.env.FIREBASE_STORAGE_BUCKET || file.storageBucket || "",
    messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID || file.messagingSenderId || "",
    appId: process.env.FIREBASE_APP_ID || file.appId || ""
  };
  config.configured = Boolean(config.apiKey && config.authDomain && config.projectId && config.appId);
  return config;
}

function configured() {
  return readConfig().configured;
}

function publicConfig() {
  const config = readConfig();
  return {
    configured: config.configured,
    apiKey: config.apiKey,
    authDomain: config.authDomain,
    projectId: config.projectId,
    storageBucket: config.storageBucket,
    messagingSenderId: config.messagingSenderId,
    appId: config.appId
  };
}

function encodeValue(value) {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number") {
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (typeof value === "string") return { stringValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeValue) } };
  if (typeof value === "object") {
    const fields = {};
    Object.entries(value).forEach(([key, item]) => {
      if (key === "id" || item === undefined) return;
      fields[key] = encodeValue(item);
    });
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
}

function decodeValue(value) {
  if (!value) return null;
  if ("stringValue" in value) return value.stringValue;
  if ("booleanValue" in value) return Boolean(value.booleanValue);
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return Number(value.doubleValue);
  if ("nullValue" in value) return null;
  if ("timestampValue" in value) return value.timestampValue;
  if ("arrayValue" in value) return (value.arrayValue.values || []).map(decodeValue);
  if ("mapValue" in value) return decodeFields(value.mapValue.fields || {});
  return null;
}

function decodeFields(fields) {
  const data = {};
  Object.entries(fields).forEach(([key, value]) => {
    data[key] = decodeValue(value);
  });
  return data;
}

function docUrl(config, collection, id) {
  const base = `https://firestore.googleapis.com/v1/projects/${config.projectId}/databases/(default)/documents`;
  return id ? `${base}/${collection}/${encodeURIComponent(id)}` : `${base}/${collection}`;
}

async function firestore(config, token, url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = body.error?.message || "Firestore rejected the request.";
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return body;
}

async function listCollection(config, token, name) {
  const rows = [];
  let pageToken = "";
  do {
    const url = new URL(docUrl(config, name));
    url.searchParams.set("pageSize", "300");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const body = await firestore(config, token, url);
    (body.documents || []).forEach((doc) => {
      const id = decodeURIComponent(doc.name.split("/").pop());
      rows.push({ id, ...decodeFields(doc.fields || {}) });
    });
    pageToken = body.nextPageToken || "";
  } while (pageToken);
  return rows;
}

async function putDoc(config, token, collection, id, data) {
  const fields = {};
  Object.entries(data).forEach(([key, value]) => {
    if (key === "id" || value === undefined) return;
    fields[key] = encodeValue(value);
  });
  await firestore(config, token, docUrl(config, collection, id), {
    method: "PATCH",
    body: JSON.stringify({ fields })
  });
}

async function deleteDoc(config, token, collection, id) {
  await firestore(config, token, docUrl(config, collection, id), { method: "DELETE" });
}

function rowHash(row) {
  if (!row || typeof row !== "object") return JSON.stringify(row);
  const { photo, image, ...rest } = row;
  const photoMark = [photo, image].map((value) => (value ? `${String(value).length}:${String(value).slice(-24)}` : "")).join(",");
  return JSON.stringify(rest) + "|" + photoMark;
}

function stamp(db) {
  db._hash = {};
  for (const name of COLLECTIONS) {
    db._hash[name] = new Map((db[name] || []).map((row) => [row.id, rowHash(row)]));
    db._seen[name] = new Set((db[name] || []).map((row) => row.id));
  }
  db._settingsHash = rowHash(db.settings);
}

function cloneDb(source) {
  const db = {
    users: source.users.map((row) => ({ ...row })),
    members: source.members.map((row) => ({ ...row })),
    plans: source.plans.map((row) => ({ ...row })),
    memberships: source.memberships.map((row) => ({ ...row })),
    attendance: source.attendance.map((row) => ({ ...row })),
    payments: source.payments.map((row) => ({ ...row })),
    settings: { ...source.settings },
    _token: source._token,
    _seen: {},
    _hash: {}
  };
  for (const name of COLLECTIONS) {
    db._seen[name] = new Set(source._seen[name] || []);
    db._hash[name] = new Map(source._hash[name] || []);
  }
  db._settingsHash = source._settingsHash;
  return db;
}

function remember(db) {
  snapshot = db;
  snapshotAt = Date.now();
}

async function load(token) {
  if (snapshot && snapshot._token === token && Date.now() - snapshotAt < 300000) return cloneDb(snapshot);
  if (!snapshotLoad) {
    snapshotLoad = loadFresh(token).finally(() => { snapshotLoad = null; });
  }
  await snapshotLoad;
  if (!snapshot || snapshot._token !== token) return cloneDb(await loadFresh(token));
  return cloneDb(snapshot);
}

async function loadFresh(token) {
  const config = readConfig();
  const db = {
    users: [],
    members: [],
    plans: [],
    memberships: [],
    attendance: [],
    payments: [],
    settings: {
      gymName: "Gold's Gym",
      currency: "EGP",
      allowDuplicateDailyCheckIn: false,
      systemEnabled: true,
      disabledComment: ""
    },
    _token: token,
    _seen: {}
  };
  await Promise.all(COLLECTIONS.map(async (name) => {
    db[name] = await listCollection(config, token, name);
  }));
  try {
    const settingsDoc = await firestore(config, token, docUrl(config, "settings", "default"));
    db.settings = { ...db.settings, ...decodeFields(settingsDoc.fields || {}) };
  } catch (error) {
    if (error.status !== 404) throw error;
  }
  db.settings.currency = "EGP";
  stamp(db);
  remember(db);
  return cloneDb(db);
}

async function save(db) {
  const config = readConfig();
  const token = db._token;
  const jobs = [];
  for (const name of COLLECTIONS) {
    const prev = db._hash?.[name] || new Map();
    const nextIds = new Set();
    for (const row of db[name]) {
      nextIds.add(row.id);
      if (prev.get(row.id) !== rowHash(row)) jobs.push(putDoc(config, token, name, row.id, row));
    }
    for (const id of (db._seen[name] || [])) {
      if (!nextIds.has(id)) jobs.push(deleteDoc(config, token, name, id));
    }
  }
  if (rowHash(db.settings) !== db._settingsHash) jobs.push(putDoc(config, token, "settings", "default", db.settings));
  if (jobs.length) await Promise.all(jobs);
  stamp(db);
  remember(db);
}

async function signingCerts() {
  if (certs && Date.now() - certsAt < 60 * 60 * 1000) return certs;
  const response = await fetch("https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com");
  if (!response.ok) throw new Error("Could not verify the sign-in token.");
  certs = await response.json();
  certsAt = Date.now();
  return certs;
}

async function verify(idToken) {
  const config = readConfig();
  const parts = String(idToken || "").split(".");
  if (parts.length !== 3) {
    const error = new Error("Sign in required.");
    error.status = 401;
    throw error;
  }
  const [headerPart, payloadPart, signaturePart] = parts;
  const header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8"));
  const payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
  const keys = await signingCerts();
  const certificate = keys[header.kid];
  if (!certificate) {
    const error = new Error("Sign in required.");
    error.status = 401;
    throw error;
  }
  const verifier = crypto.createVerify("RSA-SHA256");
  verifier.update(`${headerPart}.${payloadPart}`);
  verifier.end();
  const valid = verifier.verify(certificate, Buffer.from(signaturePart, "base64url"));
  const now = Math.floor(Date.now() / 1000);
  if (!valid || payload.aud !== config.projectId || payload.iss !== `https://securetoken.google.com/${config.projectId}` || payload.exp < now) {
    const error = new Error("Sign in required.");
    error.status = 401;
    throw error;
  }
  return {
    uid: payload.sub,
    email: payload.email || "",
    name: payload.name || ""
  };
}

async function createAuthUser(email, password) {
  const config = readConfig();
  const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${config.apiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, returnSecureToken: false })
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = body.error?.message || "";
    const error = new Error(code.includes("EMAIL_EXISTS") ? "That email is already in use." : "Could not create the staff account.");
    error.status = code.includes("EMAIL_EXISTS") ? 409 : 400;
    throw error;
  }
  return body.localId;
}

module.exports = { readConfig, configured, publicConfig, load, save, verify, createAuthUser };
