const crypto = require("crypto");

function formatDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function todayISO() {
  return formatDate(new Date());
}

function parseLocal(value) {
  const [y, m, d] = String(value).slice(0, 10).split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function addDays(value, days) {
  const date = parseLocal(value);
  date.setDate(date.getDate() + days);
  return formatDate(date);
}

function localDay(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value || "").slice(0, 10);
  return formatDate(date);
}

function id(prefix) {
  return `${prefix}_${crypto.randomBytes(4).toString("hex")}`;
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

module.exports = {
  todayISO,
  addDays,
  localDay,
  id,
  presentMembership
};
