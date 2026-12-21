export default async function handler(req, res) {
  const token = process.env.SPORTMONKS_API_TOKEN;
  const telegramToken = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;

  if (!token || !telegramToken || !chatId) {
    return res.status(500).send("Hiányzó környezeti változó.");
  }

  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Budapest",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(new Date());

    const date = `${parts.find(p => p.type === "year").value}-${parts.find(p => p.type === "month").value}-${parts.find(p => p.type === "day").value}`;

    const url = `https://api.sportmonks.com/v3/football/fixtures/date/${date}?api_token=${encodeURIComponent(token)}&include=participants`;

    const response = await fetch(url);
    const data = await response.json();

    if (!response.ok) {
      return res.status(502).send("Sportmonks API hiba.");
    }

    const matches = data.data || [];

    const message = matches.length
      ? "⚽ Foci Tippmester – mai mérkőzések\n\n" +
        matches.slice(0, 20).map(m => `• ${m.name}\n  ${m.starting_at}`).join("\n\n")
      : "⚽ Foci Tippmester\n\nMa nem találtam elérhető mérkőzést az adatforrásban.";

    await fetch(`https://api.telegram.org/bot${telegramToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: message })
    });

    return res.status(200).send("Napi mérkőzéslista elküldve.");
  } catch (error) {
    return res.status(500).send("Hiba történt a napi lekérés során.");
  }
}
