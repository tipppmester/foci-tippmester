
const TZ = "Europe/Budapest";
const API = "https://api.sportmonks.com/v3/football";

function dateInBudapest(date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(date);
}

function getScores(fixture) {
  const scores = fixture.scores || [];
  const preferred = scores.find(s =>
    ["CURRENT", "FT", "2ND_HALF"].includes(
      String(s.description || "").toUpperCase()
    )
  ) || scores[scores.length - 1];

  if (!preferred) return null;

  const home = scores.find(s =>
    String(s.score?.participant || "").toLowerCase() === "home" &&
    s.description === preferred.description
  );
  const away = scores.find(s =>
    String(s.score?.participant || "").toLowerCase() === "away" &&
    s.description === preferred.description
  );

  if (!home || !away) return null;

  return {
    home: Number(home.score.goals),
    away: Number(away.score.goals)
  };
}

function getLocation(participant) {
  return participant.meta?.location ||
    participant.location || "";
}

function getTeamStats(fixtures, teamId) {
  const completed = fixtures
    .filter(f => f.scores?.length)
    .sort((a, b) =>
      new Date(b.starting_at) - new Date(a.starting_at)
    )
    .slice(0, 5);

  let scored = 0;
  let conceded = 0;
  let goalMatches = 0;
  let corners = [];
  let cards = [];

  for (const fixture of completed) {
    const score = getScores(fixture);
    if (!score) continue;

    const team = (fixture.participants || []).find(
      p => Number(p.id) === Number(teamId)
    );

    if (!team) continue;

    if (getLocation(team) === "home") {
      scored += score.home;
      conceded += score.away;
    } else {
      scored += score.away;
      conceded += score.home;
    }
    goalMatches++;

    const cornerStats = (fixture.statistics || []).filter(s =>
      /corner/i.test(
        `${s.type?.name || ""} ${s.type?.code || ""}`
      )
    );

    if (cornerStats.length) {
      corners.push(
        cornerStats.reduce(
          (sum, s) => sum + Number(s.data?.value || 0), 0
        )
      );
    }

    const cardEvents = (fixture.events || []).filter(e =>
      /yellow card|red card|yellowcard|redcard/i.test(
        `${e.type?.name || ""} ${e.type?.code || ""}`
      )
    );

    if (fixture.events) cards.push(cardEvents.length);
  }

  return {
    matches: goalMatches,
    scored: goalMatches ? scored / goalMatches : null,
    conceded: goalMatches ? conceded / goalMatches : null,
    corners: corners.length
      ? corners.reduce((a, b) => a + b, 0) / corners.length
      : null,
    cards: cards.length
      ? cards.reduce((a, b) => a + b, 0) / cards.length
      : null
  };
}

function poisson(lambda, goals) {
  let p = Math.exp(-lambda);
  for (let i = 1; i <= goals; i++) {
    p *= lambda / i;
  }
  return p;
}

function predictions(home, away) {
  const lh = Math.max(
    0.2, (home.scored + away.conceded) / 2
  );
  const la = Math.max(
    0.2, (away.scored + home.conceded) / 2
  );

  let homeWin = 0, draw = 0, awayWin = 0;
  let over25 = 0, btts = 0;

  for (let h = 0; h <= 7; h++) {
    for (let a = 0; a <= 7; a++) {
      const p = poisson(lh, h) * poisson(la, a);

      if (h > a) homeWin += p;
      else if (h === a) draw += p;
      else awayWin += p;

      if (h + a >= 3) over25 += p;
      if (h > 0 && a > 0) btts += p;
    }
  }

  return {
    lh,
    la,
    homeWin,
    draw,
    awayWin,
    over25,
    btts
  };
}

function percent(value) {
  return `${Math.round(value * 100)}%`;
}

function makeRecommendations(p, home, away) {
  const lines = [];

  if (p.over25 >= 0.60) {
    lines.push(`⚽ Több mint 2,5 gól: ${percent(p.over25)}`);
  } else if (p.over25 <= 0.40) {
    lines.push(`⚽ Kevesebb mint 2,5 gól: ${percent(1-p.over25)}`);
  }

  if (p.btts >= 0.60) {
    lines.push(`🎯 Mindkét csapat gólt szerez: ${percent(p.btts)}`);
  } else if (p.btts <= 0.40) {
    lines.push(`🎯 Nem szerez mindkét csapat gólt: ${percent(1-p.btts)}`);
  }

  const outcomes = [
    ["Hazai győzelem", p.homeWin],
    ["Döntetlen", p.draw],
    ["Vendég győzelem", p.awayWin]
  ].sort((a, b) => b[1] - a[1]);

  if (outcomes[0][1] >= 0.48) {
    lines.push(`🏆 1X2 becslés: ${outcomes[0][0]} (${percent(outcomes[0][1])})`);
  }

  if (home.corners !== null && away.corners !== null) {
    const total = home.corners + away.corners;
    lines.push(`🚩 Becsült összes szöglet: ${total.toFixed(1)}`);
  }

  if (home.cards !== null && away.cards !== null) {
    const total = home.cards + away.cards;
    lines.push(`🟨 Becsült lapok száma: ${total.toFixed(1)}`);
  }

  return lines;
}

async function apiGet(path, token) {
  const response = await fetch(
    `${API}${path}${path.includes("?") ? "&" : "?"}api_token=${encodeURIComponent(token)}`,
    { headers: { Accept: "application/json" } }
  );

  const data = await response.json();

  if (!response.ok) {
    throw new Error(`Sportmonks API hiba: ${response.status}`);
  }

  return data.data;
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).send("GET kérés szükséges.");
  }

  const token = process.env.SPORTMONKS_API_TOKEN;
  const telegramToken = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;

  if (!token || !telegramToken || !chatId) {
    return res.status(500).send("Hiányzó környezeti változó.");
  }

  try {
    const today = dateInBudapest(new Date());
    const from = dateInBudapest(
      new Date(Date.now() - 45 * 24 * 60 * 60 * 1000)
    );

    const fixtures = await apiGet(
      `/fixtures/date/${today}?include=participants&timezone=${TZ}&per_page=50`,
      token
    );

    const upcoming = (fixtures || [])
      .filter(f => f.starting_at && f.participants?.length >= 2)
      .filter(f => new Date(f.starting_at) > new Date())
      .slice(0, 5);

    if (!upcoming.length) {
      await fetch(
        `https://api.telegram.org/bot${telegramToken}/sendMessage`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: chatId,
            text: `⚽ Foci Tippmester\n\n${today} napra nem található további mérkőzés.`
          })
        }
      );

      return res.status(200).send("Nincs további mai mérkőzés.");
    }

    const messages = [];

    for (const fixture of upcoming) {
      const homeTeam = fixture.participants.find(
        p => getLocation(p) === "home"
      );
      const awayTeam = fixture.participants.find(
        p => getLocation(p) === "away"
      );

      if (!homeTeam || !awayTeam) continue;

      const [homeFixtures, awayFixtures] = await Promise.all([
        apiGet(
          `/fixtures/between/${from}/${today}/${homeTeam.id}?include=participants;scores;statistics.type;events.type&per_page=50&order=desc`,
          token
        ),
        apiGet(
          `/fixtures/between/${from}/${today}/${awayTeam.id}?include=participants;scores;statistics.type;events.type&per_page=50&order=desc`,
          token
        )
      ]);

      const home = getTeamStats(homeFixtures || [], homeTeam.id);
      const away = getTeamStats(awayFixtures || [], awayTeam.id);

      const kickoff = new Date(
        fixture.starting_at.replace(" ", "T") + "Z"
      ).toLocaleTimeString("hu-HU", {
        timeZone: TZ,
        hour: "2-digit",
        minute: "2-digit"
      });

      let text = `⚽ ${homeTeam.name} – ${awayTeam.name}\n🕒 ${kickoff}\n`;

      if (home.matches < 3 || away.matches < 3) {
        text += "\n⚠️ Kevés korábbi mérkőzésadat – nincs megbízható tipp.";
      } else {
        const p = predictions(home, away);
        const picks = makeRecommendations(p, home, away);

        text += `\n📊 Utolsó mérkőzések alapján:\n`;
        text += `Hazai átlag: ${home.scored.toFixed(2)} lőtt, ${home.conceded.toFixed(2)} kapott gól\n`;
        text += `Vendég átlag: ${away.scored.toFixed(2)} lőtt, ${away.conceded.toFixed(2)} kapott gól\n`;

        text += "\n" + (
          picks.length
            ? picks.join("\n")
            : "Nincs elég erős statisztikai jelzés."
        );

        text += "\n\nKockázat: közepes vagy magas – becslés, nem biztos tipp.";
      }

      messages.push(text);
    }

    const message =
      `⚽ FOCI TIPPMESTER – ${today}\n\n` +
      messages.join("\n\n━━━━━━━━━━━━━━\n\n") +
      "\n\nℹ️ A becslések korábbi adatokon alapulnak. Nem garantálnak nyereményt.";

    const telegramResponse = await fetch(
      `https://api.telegram.org/bot${telegramToken}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: message
        })
      }
    );

    if (!telegramResponse.ok) {
      throw new Error("Telegram küldési hiba.");
    }

    return res.status(200).send("A napi elemzés elküldve.");
  } catch (error) {
    return res.status(500).send(
      "Hiba történt az elemzés során. Ellenőrizd a Sportmonks hozzáférést és az adatlefedettséget."
    );
  }
}
