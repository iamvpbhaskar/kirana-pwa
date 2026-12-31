// Optional 100% free forgot-PIN email sender using Google Apps Script
// Deploy as Web App -> Execute as: Me -> Access: Anyone
// Set Script Property RESET_WEBHOOK_SECRET to match the API .env value.
function doPost(e) {
  try {
    var data = JSON.parse(e.postData.contents);
    var secret = PropertiesService.getScriptProperties().getProperty("RESET_WEBHOOK_SECRET");
    if (!secret || data.secret !== secret || typeof data.to !== "string" ||
        !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(data.to) ||
        !/^\d{10}$/.test(data.phone) || !/^[a-f0-9]{64}$/.test(data.resetToken)) throw new Error();
    var to = data.to;
    var expires = Date.parse(data.expiresAt);
    if (!isFinite(expires) || expires <= Date.now()) throw new Error();
    var message = data.language === "hi"
      ? ["पिन रीसेट कोड", "कोड 15 मिनट तक मान्य है। इसे खाते में चिपकाएँ और नया पिन डालें। कोड साझा न करें। अनुरोध नहीं किया तो यह ईमेल अनदेखा करें।"]
      : data.language === "en"
      ? ["PIN reset code", "Paste this code in Account and enter a new PIN within 15 minutes. Never share the code. Ignore this message if you did not request it."]
      : ["PIN reset code", "15 minute ke andar Account mein code paste karke naya PIN dalein. Code share na karein. Request nahi ki toh email ignore karein."];
    var subject = "Kirana Khata - " + message[0];
    var body = "Kirana Khata ••••" + data.phone.slice(-4) + "\n\n" + data.resetToken + "\n\n" + message[1];
    MailApp.sendEmail(to, subject, body);
    return ContentService.createTextOutput(JSON.stringify({ ok: true })).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: "Request could not be completed." })).setMimeType(ContentService.MimeType.JSON);
  }
}
