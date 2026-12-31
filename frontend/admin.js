"use strict";
(() => {
  const el = id => document.getElementById(id);
  const tabs = [...document.querySelectorAll("nav button:not(#refresh)")];
  const fields = ["shopName", "phone", "email", "preferredLanguage"];
  let key = "", overview, shops = [], tab = 0, editing, version = 0;
  function clear() {
    version++;
    key = "";
    overview = editing = null;
    shops = [];
    tab = 0;
    el("access").hidden = false;
    el("identity").hidden = el("dashboard").hidden = true;
    el("editor").close();
    for (const form of document.forms) form.reset();
    for (const id of ["actor","metrics","rows","head","notice","target","problem","error"]) el(id).replaceChildren();
  }
  async function request(path, body) {
    if (!window.RENDER_API_URL) throw Error("Service configuration is unavailable.");
    const generation = version;
    const res = await fetch(window.RENDER_API_URL + "/api/admin/" + path, {
      cache: "no-store", redirect: "error", credentials: "omit",
      headers: { "x-admin-key": key, ...(body && { "Content-Type": "application/json" }) },
      method: !body ? "GET" : path.endsWith("reset-pin") ? "POST" : "PATCH",
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (generation !== version) throw Error("Request cancelled.");
    if (res.status === 401) {
      clear();
      throw Error("Access denied. Check the admin key.");
    }
    if (!res.ok) throw Error(data.error || "Request failed.");
    return data;
  }
  const node = (tag, text) => {
    const n = document.createElement(tag);
    n.textContent = text ?? "—";
    return n;
  };
  const date = value => value ? new Date(value).toLocaleString() : "—";
  function metric(label, value) {
    const card = node("article", "");
    card.append(node("small", label), node("strong", value));
    return card;
  }
  function action(shop, path, label) {
    const button = node("button", label);
    button.onclick = () => {
      editing = { shop, path };
      el("change").reset();
      el("heading").textContent = label;
      el("target").textContent = shop.shopName + " · " + shop.phone;
      el("details").hidden = path !== "account";
      for (const field of fields) {
        el(field).disabled = path !== "account";
        el(field).value = shop[field] || "";
      }
      el("impact").textContent = ({
        account: "Verify ownership first. Changing the phone moves the shop’s ledger and signs out existing sessions.",
        status: "This signs out existing sessions. Disabled shops cannot log in or sync.",
        "reset-pin": "Sends a 15-minute code to the registered recovery inbox and revokes current sessions. No PIN is shown here.",
      })[path];
      el("problem").textContent = "";
      el("apply").textContent = path === "account" ? "Save changes" : path === "reset-pin" ? "Send reset email" : label;
      el("editor").showModal();
    };
    return button;
  }
  function render() {
    el("actor").textContent = overview.adminEmail;
    el("metrics").replaceChildren(...[
      ["Total shops", "totalShops"], ["Active", "activeShops"], ["Disabled", "disabledShops"],
      ["Customers", "customerCount"], ["Entries", "entryCount"], ["Errors · 24h", "errorCount"],
    ].map(([label, field]) => metric(label, overview[field])));
    tabs.forEach((button, i) => button.setAttribute("aria-pressed", String(i === tab)));
    el("filter").hidden = tab !== 0;
    const headings = [
      ["Shop / contact", "Status", "Language", "Registered", "Last active", "Customers", "Entries", "Actions"],
      ["Time", "Operation", "HTTP status", "Shop ID"],
      ["Time", "Developer", "Action", "Shop ID", "Reason", "Changed fields"],
    ][tab];
    const head = node("tr", "");
    head.append(...headings.map(label => node("th", label)));
    el("head").replaceChildren(head);
    const records = [shops, overview.recentErrors, overview.recentAudits][tab];
    el("empty").hidden = records.length > 0;
    el("rows").replaceChildren(...records.map(row => {
      const tr = node("tr", "");
      if (tab === 0) {
        const contact = node("td", "");
        contact.append(node("strong", row.shopName), node("small", row.phone), node("small", row.email));
        const status = node("td", row.status);
        status.className = row.status === "active" ? "ok" : "warn";
        const controls = node("td", "");
        controls.append(action(row, "account", "Edit account / change phone"), action(row, "reset-pin", "Reset PIN by email"),
          action(row, "status", row.status === "active" ? "Disable" : "Enable"));
        tr.append(contact, status, node("td", row.preferredLanguage), node("td", date(row.createdAt)),
          node("td", date(row.lastActiveAt)), node("td", row.customerCount), node("td", row.entryCount), controls);
      } else {
        const cells = tab === 1 ? [date(row.timestamp), row.action, row.httpStatus, row.shopId]
          : [date(row.timestamp), row.actorEmail, row.action, row.shopId, row.reason, row.changedFields.join(", ")];
        tr.append(...cells.map(value => node("td", value)));
      }
      return tr;
    }));
  }
  async function refresh() {
    const results = await Promise.all([request("overview"), request("shops?q=" + encodeURIComponent(el("search").value))]);
    [overview, shops] = results;
    render();
    el("dashboard").hidden = el("identity").hidden = false;
    el("access").hidden = true;
    el("error").textContent = "";
  }
  async function load() {
    el("refresh").disabled = true;
    try { await refresh(); }
    catch (err) {
      if (!overview) clear();
      el("error").textContent = err.message;
    } finally { el("refresh").disabled = false; }
  }
  el("access").onsubmit = async e => {
    e.preventDefault();
    key = el("key").value;
    el("key").value = "";
    await load();
  };
  el("filter").onsubmit = async e => {
    e.preventDefault();
    try {
      shops = await request("shops?q=" + encodeURIComponent(el("search").value));
      render();
    } catch (err) { el("error").textContent = err.message; }
  };
  el("change").onsubmit = async e => {
    e.preventDefault();
    const { shop, path } = editing;
    const body = { reason: el("reason").value.trim() };
    if (path === "status") body.status = shop.status === "active" ? "disabled" : "active";
    if (path === "account") for (const field of fields) {
      const value = el(field).value.trim();
      if (value !== shop[field]) body[field] = value;
    }
    el("apply").disabled = true;
    try {
      await request("shops/" + shop._id + "/" + path, body);
      el("editor").close();
      el("notice").textContent = path === "reset-pin" ? "Reset email sent." : "Account updated.";
      await load();
    } catch (err) {
      el(el("editor").open ? "problem" : "error").textContent = err.message;
    } finally { el("apply").disabled = false; }
  };
  tabs.forEach((button, i) => button.onclick = () => { tab = i; render(); });
  el("cancel").onclick = () => el("editor").close();
  el("refresh").onclick = load;
  el("signout").onclick = clear;
  window.addEventListener("pagehide", clear);
})();
