export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(200).send("Foci Tippmester működik.");
  }

  const token = process.env.TELEGRAM_BOT_TOKEN;

  if (!token) {
    return res.status(500).send("Hiányzik a Telegram token.");
  }

  const message = req.body?.message;

  if (!message?.chat?.id) {
    return res.status(200).send("OK");
  }

  const chatId = message.chat.id;
  const command = (message.text || "").trim().toLowerCase();

  let reply;

  if (command === "/start") {
    reply = "Üdvözöl a Foci Tippmester! ⚽\n\nÍrd be: /tippek – napi focitippek";
  } else if (command === "/tippek" || command === "tippek") {
    reply = "⚽ Foci Tippmester\n\nA tippadatok szolgáltatása még nincs beállítva. Hamarosan elérhető lesz a mérkőzések elemzése.";
  } else {
    reply = "Írd be: /tippek a napi tippekhez.";
  }

  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: reply
    })
  });

  return res.status(200).send("OK");
}
