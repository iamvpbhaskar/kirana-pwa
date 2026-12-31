"use strict";
(() => {
  const el = id => document.getElementById(id);
  const tabs = [...document.querySelectorAll("nav button:not(#refresh)")];
  const fields = ["shopName", "phone", "email", "preferredLanguage"];
  const storageKey = "kiranaAdminSession";
  const expired = "Session expired — please sign in again";
  let bearer = "", timer, overview, shops = [], tab = 0, editing, version = 0;
  function remember(token) {
    bearer = token;
    try {
      if (token) sessionStorage.setItem(storageKey, token);
      else sessionStorage.removeItem(storageKey);
    } catch { /* In private mode, keep the fallback in memory. */ }
  }
  function clear() {
    version++;
    clearInterval(timer);
    remember("");
    try { sessionStorage.removeItem("adminExpiresAt"); } catch {}
    el("countdown").textContent = "";
    overview = editing = null;
    shops = [];
    tab = 0;
    el("access").hidden = false;
    el("identity").hidden = el("dashboard").hidden = true;
    el("editor").close();
    for (const form of document.forms) form.reset();
    for (const id of ["metrics","shopsCount","errorsCount","auditsCount","rows","head","notice","target","problem","error"]) el(id).replaceChildren();
  }
  function countdown(expiresAt) {
    try { sessionStorage.setItem("adminExpiresAt", String(expiresAt)); } catch {}
    clearInterval(timer);
    function tick() {
      const left = expiresAt - Date.now();
      if (left <= 0) {
        clear();
        el("error").textContent = expired;
        return;
      }
      el("countdown").textContent = "Session: " + Math.ceil(left / 60000) + "m left";
    }
    timer = setInterval(tick, 1000);
    tick();
  }
  async function request(path, body) {
    if (!window.RENDER_API_URL) throw Error("Service configuration is unavailable.");
    const generation = version;
    const res = await fetch(window.RENDER_API_URL + "/api/admin/" + path, {
      cache: "no-store", redirect: "error", credentials: "include",
      signal: AbortSignal.timeout(60000),
      headers: {
        ...(bearer && path !== "auth/session" && { Authorization: "Bearer " + bearer }),
        ...(body && { "Content-Type": "application/json" }),
      },
      method: !body ? "GET" : path.startsWith("auth/") || path.endsWith("reset-pin") ? "POST" : "PATCH",
      body: JSON.stringify(body),
    });
    if (generation !== version) throw Error("Request cancelled.");
    if (res.status === 401) {
      if (path === "auth/me" || path === "auth/session") throw Object.assign(Error("Access denied. Check the admin key."), { status: 401 });
      clear();
      throw Error(expired);
    }
    const data = await res.json();
    if (generation !== version) throw Error("Request cancelled.");
    if (!res.ok) throw Error(data.error || "Request failed.");
    return data;
  }
  const node = (tag, text) => {
    const n = document.createElement(tag);
    n.textContent = text ?? "—";
    return n;
  };
  const timestamp = new Intl.DateTimeFormat("en-GB", { dateStyle: "short", timeStyle: "medium" });
  const date = value => value ? timestamp.format(new Date(value)) : "—";
  const number = value => value == null ? "—" : value.toLocaleString("en-IN");
  function metric(label, field) {
    const value = overview[field];
    const card = node("article", "");
    card.className = value ? field : "";
    card.append(node("small", label), node("strong", number(value)));
    return card;
  }
  function shopContact(shop) {
    const cell = node("td", "");
    const wrap = node("div", "");
    wrap.className = "shop-contact";
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const use = document.createElementNS(icon.namespaceURI, "use");
    use.setAttribute("href", "#shop-icon");
    icon.setAttribute("aria-hidden", "true");
    icon.append(use);
    const info = node("div", "");
    const details = node("small", "");
    details.append(node("span", shop.phone));
    if (shop.email) details.append(node("span", shop.email));
    info.append(node("strong", shop.shopName), details);
    wrap.append(icon, info);
    cell.append(wrap);
    return cell;
  }
  function action(shop, path, label) {
    const button = node("button", label);
    button.className = path === "status" ? (shop.status === "active" ? "disable" : "enable") : path;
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
        "reset-pin": "Sends a 20-minute link to the registered recovery inbox and revokes current sessions. No PIN is shown here.",
      })[path];
      el("problem").textContent = "";
      el("apply").textContent = path === "account" ? "Save changes" : path === "reset-pin" ? "Send reset email" : label;
      el("editor").showModal();
    };
    return button;
  }
  function render() {
    el("metrics").replaceChildren(...[
      ["Total Shops", "totalShops"], ["Active", "activeShops"], ["Disabled", "disabledShops"],
      ["Customers", "customerCount"], ["Entries", "entryCount"], ["Errors (24h)", "errorCount"],
    ].map(([label, field]) => metric(label, field)));
    const groups = [shops, overview.recentErrors || [], overview.recentAudits || []];
    ["shopsCount", "errorsCount", "auditsCount"].forEach((id, i) => {
      el(id).textContent = number(groups[i].length);
    });
    tabs.forEach((button, i) => button.setAttribute("aria-pressed", String(i === tab)));
    el("filter").hidden = tab !== 0;
    el("records").className = ["shops", "errors", "audits"][tab];
    el("records").setAttribute("aria-label", ["Shops", "Error logs", "Audit trail"][tab]);
    const headings = [
      ["Shop / Contact", "Status", "Language", "Registered", "Last Active", "Customers", "Entries", "Actions"],
      ["Time", "Operation", "HTTP status", "Shop ID"],
      ["Time", "Developer", "Action", "Shop ID", "Reason", "Changed fields"],
    ][tab];
    const head = node("tr", "");
    head.append(...headings.map(label => node("th", label)));
    el("head").replaceChildren(head);
    const records = groups[tab];
    el("empty").hidden = records.length > 0;
    el("rows").replaceChildren(...records.map(row => {
      const tr = node("tr", "");
      if (tab === 0) {
        const status = node("td", "");
        const chip = node("span", row.status);
        chip.className = row.status === "active" ? "pill active" : "pill disabled";
        status.append(chip);
        const language = node("td", "");
        const name = { hi: "Hindi (hi)", en: "English (en)", hinglish: "Hinglish" }[row.preferredLanguage];
        const tag = node("span", name || row.preferredLanguage);
        tag.className = "pill";
        language.append(tag);
        const controls = node("td", "");
        const actions = node("div", "");
        actions.className = "actions";
        actions.append(action(row, "account", "Edit Account"), action(row, "reset-pin", "Reset PIN by Email"),
          action(row, "status", row.status === "active" ? "Disable" : "Enable"));
        controls.append(actions);
        tr.append(shopContact(row), status, language, node("td", date(row.createdAt)),
          node("td", date(row.lastActiveAt)), node("td", number(row.customerCount)), node("td", number(row.entryCount)), controls);
      } else {
        const cells = tab === 1 ? [date(row.timestamp), row.action, row.httpStatus, row.shopId]
          : [date(row.timestamp), row.actorEmail, row.action, row.shopId, row.reason, row.changedFields?.join(", ") || "—"];
        tr.append(...cells.map(value => node("td", value)));
      }
      headings.forEach((label, i) => tr.cells[i].setAttribute("data-label", label));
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
  async function restore() {
    let hadSession = false;
    try {
      bearer = sessionStorage.getItem(storageKey) || "";
      hadSession = !!bearer || !!sessionStorage.getItem("adminExpiresAt");
    } catch { bearer = ""; }
    try {
      const { expiresAt } = await request("auth/me");
      countdown(expiresAt);
      await load();
    } catch (err) {
      clear();
      el("error").textContent = err.status === 401 ? (hadSession ? expired : "") : "Could not verify session. Please sign in.";
    }
  }
  el("access").onsubmit = async e => {
    e.preventDefault();
    let apiKey = el("key").value.trim();
    el("key").value = "";
    if (!/^[\x21-\x7e]+$/.test(apiKey)) {
      el("error").textContent = "Paste the exact ASCII admin key without extra spaces.";
      return;
    }
    el("signin").disabled = true;
    try {
      const exchange = request("auth/session", { apiKey });
      apiKey = "";
      const { sessionToken, expiresAt } = await exchange;
      // Only retain a bearer if this browser blocks the cross-site cookie.
      try { await request("auth/me"); }
      catch (err) {
        if (err.status !== 401) throw err;
        remember(sessionToken);
      }
      countdown(expiresAt);
      await load();
    } catch (err) {
      clear();
      el("error").textContent = err.message;
    } finally { el("signin").disabled = false; }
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
  el("signout").onclick = async () => {
    el("signout").disabled = true;
    el("dashboard").hidden = true;
    el("editor").close();
    try {
      await request("auth/logout", {});
      clear();
    } catch {
      clear();
      el("error").textContent = "Could not confirm server sign-out. Close this browser or clear site cookies.";
    } finally { el("signout").disabled = false; }
  };
  window.addEventListener("pagehide", () => {
    clearInterval(timer);
    el("identity").hidden = el("dashboard").hidden = el("access").hidden = true;
    el("editor").close();
    el("key").value = "";
  });
  window.addEventListener("pageshow", event => { if (event.persisted) restore(); });
  restore();
})();
