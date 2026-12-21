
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

  async function sendMessage(text) {
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text
      })
    });
  }

  if (command === "/start") {
    await sendMessage(
      "Üdvözöl a Foci Tippmester! ⚽\n\nÍrd be: /tippek – napi focitippek"
    );
  } else if (command === "/tippek" || command === "tippek") {
    await sendMessage("⚽ Lekérem a mai mérkőzéseket és elemzéseket...");

    try {
      const response = await fetch(
        "https://foci-tippmester.vercel.app/api/daily"
      );

      if (!response.ok) {
        throw new Error("A napi elemzés lekérése sikertelen.");
      }
    } catch (error) {
      await sendMessage(
        "Sajnos most nem sikerült lekérni a tippeket. Próbáld újra később."
      );
    }
  } else {
    await sendMessage("Írd be: /tippek a napi tippekhez.");
  }

  return res.status(200).send("OK");
}
