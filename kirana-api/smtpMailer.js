"use strict";
const net = require("node:net");
const tls = require("node:tls");
const { randomBytes } = require("node:crypto");
const { on } = require("node:events");

const fields = ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "SMTP_FROM"];
const mailbox = value => typeof value === "string" && value.length <= 254 &&
  /^[a-z0-9.!#$%&'*+/=?^_{|}~-]+@[a-z0-9.-]+\.[a-z0-9-]+$/i.test(value);

function config() {
  const missing = fields.filter(name => !process.env[name]?.trim());
  if (missing.length) throw Error("Missing SMTP configuration: " + missing.join(", "));
  const { SMTP_HOST: host, SMTP_PORT: port, SMTP_USER: user, SMTP_PASS: pass, SMTP_FROM: from } = process.env;
  if (!["465", "587"].includes(port) || !mailbox(from)) throw Error("Invalid SMTP port or sender address.");
  return { host, port: Number(port), user, pass, from };
}

function message(from, to, subject, text, html) {
  const boundary = randomBytes(18).toString("hex");
  const part = (type, content) => [
    "--" + boundary, "Content-Type: text/" + type + "; charset=UTF-8",
    "Content-Transfer-Encoding: base64", "",
    Buffer.from(content.replace(/\r\n?|\n/g, "\r\n")).toString("base64").match(/.{1,76}/g)?.join("\r\n") || "",
  ];
  const lines = [
    "From: " + from, "To: " + to, "Date: " + new Date().toUTCString(),
    "Message-ID: <" + boundary + "@" + from.split("@")[1] + ">",
    "Subject: =?UTF-8?B?" + Buffer.from(subject).toString("base64") + "?=",
    "MIME-Version: 1.0", 'Content-Type: multipart/alternative; boundary="' + boundary + '"', "",
    ...part("plain", text), ...part("html", html), "--" + boundary + "--",
  ];
  return lines.join("\r\n").replace(/^\./gm, "..") + "\r\n.";
}

// A reply may span TCP chunks and multiple continuation lines.
function replies(socket) {
  const chunks = on(socket, "data", { close: ["close"] });
  let pending = "";
  return {
    close: () => chunks.return(),
    async read(expected) {
      let response = "";
      for (;;) {
        const end = pending.indexOf("\r\n");
        if (end < 0) {
          const { value, done } = await chunks.next();
          if (done) throw Error();
          pending += value.toString("ascii");
          if (pending.length + response.length > 65536) throw Error();
          continue;
        }
        const line = pending.slice(0, end);
        pending = pending.slice(end + 2);
        if (!/^\d{3}([ -]|$)/.test(line) || !expected.includes(Number(line.slice(0, 3)))) throw Error();
        response += line.slice(4) + "\n";
        if (line[3] !== "-") {
          if (pending) throw Error();
          return response;
        }
      }
    },
  };
}

async function sendMail({ to, subject, text, html }) {
  const { host, port, user, pass, from } = config();
  if (!mailbox(to)) throw Error("Invalid email recipient.");
  const options = { host, port, servername: host, rejectUnauthorized: true, minVersion: "TLSv1.2" };
  let socket, reader, stage = "connection", timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; socket?.destroy(); }, 20000);
  const command = (line, ...codes) => {
    socket.write(line + "\r\n");
    return reader.read(codes);
  };
  try {
    socket = port === 465 ? tls.connect(options) : net.connect({ host, port });
    reader = replies(socket);
    await reader.read([220]);
    let capabilities = await command("EHLO kirana.local", 250);
    if (port === 587) {
      stage = "STARTTLS";
      if (!/^STARTTLS\s*$/im.test(capabilities)) throw Error();
      await command("STARTTLS", 220);
      await reader.close();
      socket = tls.connect({ ...options, socket });
      reader = replies(socket);
      capabilities = await command("EHLO kirana.local", 250);
    }
    stage = "authentication";
    if (!socket.authorized || !/^AUTH[ =].*\bLOGIN\b/im.test(capabilities)) throw Error();
    await command("AUTH LOGIN", 334);
    await command(Buffer.from(user).toString("base64"), 334);
    await command(Buffer.from(pass).toString("base64"), 235);
    stage = "delivery";
    await command("MAIL FROM:<" + from + ">", 250);
    await command("RCPT TO:<" + to + ">", 250, 251);
    await command("DATA", 354);
    await command(message(from, to, subject, text, html), 250);
    // A dropped QUIT reply cannot undo acceptance of DATA.
    await command("QUIT", 221).catch(() => {});
  } catch {
    throw Error(timedOut ? "SMTP timed out." : "SMTP " + stage + " failed.");
  } finally {
    clearTimeout(timeout);
    socket?.destroy();
    await reader?.close();
  }
}

module.exports = { sendMail, config, requested: () => fields.some(name => process.env[name]?.trim()) };
