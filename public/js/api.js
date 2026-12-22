const api = {
  token: "",
  setToken(token) {
    this.token = token || "";
    if (token) localStorage.setItem("gg_token", token);
    else localStorage.removeItem("gg_token");
  },
  hosted() {
    const host = location.hostname;
    return host.endsWith(".web.app") || host.endsWith(".firebaseapp.com");
  },
  async request(path, options = {}) {
    if (this.hosted() && window.gymCloud) return window.gymCloud.request(path, options);
    if (window.gymAuth?.currentUser) this.token = await window.gymAuth.currentUser.getIdToken();
    const headers = { ...(options.headers || {}) };
    if (options.body) headers["Content-Type"] = "application/json";
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    const response = await fetch(path, { ...options, headers });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || "Request failed.");
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return data;
  },
  get(path) {
    return this.request(path);
  },
  post(path, body) {
    return this.request(path, { method: "POST", body: JSON.stringify(body || {}) });
  },
  put(path, body) {
    return this.request(path, { method: "PUT", body: JSON.stringify(body || {}) });
  },
  del(path) {
    return this.request(path, { method: "DELETE" });
  }
};
