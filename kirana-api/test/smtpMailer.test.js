const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { randomBytes } = require("node:crypto");
const mailer = require("../smtpMailer");
const message = { to: "shop@example.org", subject: "Reset PIN", text: "Line\n.test", html: "<p>Hello</p>" };

test("missing SMTP configuration fails cleanly", async () => {
  delete process.env.SMTP_PASS;
  await assert.rejects(mailer.sendMail(message), /Missing SMTP configuration: .*SMTP_PASS/);
});

for (const port of [465, 587]) test("SMTP transport on " + port, async t => {
  Object.assign(process.env, { SMTP_HOST: "smtp.example.org", SMTP_PORT: String(port),
    SMTP_USER: randomBytes(16).toString("hex"), SMTP_PASS: randomBytes(16).toString("hex"), SMTP_FROM: "sender@example.org" });
  let encrypted = false, delivered = false, closed = false;
  const socket = new EventEmitter();
  const reply = text => queueMicrotask(() => {
    socket.emit("data", Buffer.from(text.slice(0, 2)));
    socket.emit("data", Buffer.from(text.slice(2) + "\r\n"));
  });
  socket.destroy = () => { closed = true; socket.emit("close"); };
  const commands = [
    ...(port === 587 ? [["EHLO kirana.local", "250-server\r\n250 STARTTLS"], ["STARTTLS", "220 Ready"]] : []),
    ["EHLO kirana.local", "250-server\r\n250 AUTH PLAIN LOGIN"], ["AUTH LOGIN", "334 User"],
    [Buffer.from(process.env.SMTP_USER).toString("base64"), "334 Password"],
    [Buffer.from(process.env.SMTP_PASS).toString("base64"), "235 Accepted"],
    ["MAIL FROM:<sender@example.org>", "250 OK"], ["RCPT TO:<shop@example.org>", "250 OK"],
    ["DATA", "354 Continue"], [null, "250 Accepted"], ["QUIT", "221 Bye"],
  ];
  socket.write = value => {
    assert.ok(value.endsWith("\r\n") && !/(?<!\r)\n/.test(value));
    const [expected, response] = commands.shift();
    if (!encrypted) assert.ok(/^(EHLO |STARTTLS)/.test(value));
    if (expected === null) {
      assert.ok(value.includes("multipart/alternative") && value.endsWith("\r\n.\r\n"));
      assert.ok(value.includes(Buffer.from("Line\r\n.test").toString("base64")));
      assert.ok(value.includes(Buffer.from(message.html).toString("base64")));
      delivered = true;
    } else assert.ok(value === expected + "\r\n");
    reply(response);
  };
  t.mock.method(require("node:net"), "connect", () => {
    assert.equal(port, 587);
    reply("220 Hello");
    return socket;
  });
  t.mock.method(require("node:tls"), "connect", options => {
    assert.equal(options.rejectUnauthorized, true);
    assert.equal(options.servername, process.env.SMTP_HOST);
    if (port === 587) assert.ok(options.socket === socket && commands.length === 9);
    else reply("220 Hello");
    encrypted = socket.authorized = true;
    return socket;
  });
  await assert.rejects(mailer.sendMail({ ...message, to: "a@example.org\r\nBcc: bad@example.org" }), /recipient/);
  await mailer.sendMail(message);
  assert.ok(delivered && closed && commands.length === 0);
});
