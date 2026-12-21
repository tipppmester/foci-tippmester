
export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).send("Method not allowed");
  }

  const apiToken = process.env.SPORTMONKS_API_TOKEN;
  const telegramToken = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;

  if (!apiToken || !telegramToken || !chatId) {
    return res.status(500).send("Hiányzó környezeti változó.");
  }

  const base = "https://api.sportmonks.com/v3/football";

  async function api(path) {
    const separator = path.includes("?") ? "&" : "?";
    const response = await fetch(
      `${base}${path}${separator}api_token=${apiToken}`
    );

    const json = await response.json();

    if (!response.ok || json.message) {
      throw new Error(json.message || "Sportmonks API hiba");
    }

    return json.data || [];
  }

  async function sendTelegram(text) {
    const response = await fetch(
      `https://api.telegram.org/bot${telegramToken}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text
        })
      }
    );

    if (!response.ok) {
      throw new Error("Telegram küldési hiba");
    }
  }

  function dateInBudapest(date) {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Budapest",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(date);
  }

  function getTeamId(fixture, location) {
    const participant = (fixture.participants || []).find(
      p => p.meta?.location === location
    );
    return participant?.id || null;
  }

  function getTeamName(fixture, location) {
    const participant = (fixture.participants || []).find(
      p => p.meta?.location === location
    );
    return participant?.name || "Ismeretlen csapat";
  }

  function getGoals(fixture, teamId) {
    const scores = fixture.scores || [];

    const preferred = ["CURRENT", "FT", "2ND_HALF"];

    for (const description of preferred) {
      const item = scores.find(s =>
        Number(s.participant_id) === Number(teamId) &&
        s.description === description &&
        Number.isFinite(Number(s.score?.goals))
      );

      if (item) return Number(item.score.goals);
    }

    return null;
  }

  function getMatchGoals(fixture) {
    const homeId = getTeamId(fixture, "home");
    const awayId = getTeamId(fixture, "away");

    if (!homeId || !awayId) return null;

    const homeGoals = getGoals(fixture, homeId);
    const awayGoals = getGoals(fixture, awayId);

    if (homeGoals === null || awayGoals === null) return null;

    return { homeGoals, awayGoals };
  }

  function getStatisticTotal(fixture, typeIds) {
    const stats = (fixture.statistics || []).filter(
      s => typeIds.includes(Number(s.type_id))
    );

    const teams = new Map();

    for (const stat of stats) {
      const participantId = stat.participant_id;
      const value = Number(stat.data?.value);

      if (
        participantId === null ||
        participantId === undefined ||
        !Number.isFinite(value)
      ) continue;

      const key = String(participantId);

      if (!teams.has(key)) teams.set(key, 0);
      teams.set(key, teams.get(key) + value);
    }

    // Csak akkor fogadjuk el, ha mindkét csapat adata megvan.
    if (teams.size !== 2) return null;

    return [...teams.values()].reduce((a, b) => a + b, 0);
  }

  function average(values) {
    if (!values.length) return null;
    return values.reduce((a, b) => a + b, 0) / values.length;
  }

  function poisson(lambda, k) {
    let result = Math.exp(-lambda);

    for (let i = 1; i <= k; i++) {
      result *= lambda / i;
    }

    return result;
  }

  function estimate(homeAvg, awayAvg) {
    let homeWin = 0;
    let draw = 0;
    let awayWin = 0;
    let over25 = 0;
    let btts = 0;

    for (let h = 0; h <= 8; h++) {
      for (let a = 0; a <= 8; a++) {
        const probability =
          poisson(homeAvg, h) * poisson(awayAvg, a);

        if (h > a) homeWin += probability;
        else if (h === a) draw += probability;
        else awayWin += probability;

        if (h + a > 2) over25 += probability;
        if (h > 0 && a > 0) btts += probability;
      }
    }

    return {
      homeWin,
      draw,
      awayWin,
      over25,
      btts
    };
  }

  try {
    const today = dateInBudapest(new Date());

    const fixtures = await api(
      `/fixtures/date/${today}?include=participants&timezone=Europe/Budapest&per_page=50`
    );

    const now = Math.floor(Date.now() / 1000);

    const upcoming = fixtures
      .filter(f =>
        f.starting_at_timestamp &&
        Number(f.starting_at_timestamp) > now &&
        getTeamId(f, "home") &&
        getTeamId(f, "away")
      )
      .slice(0, 5);

    if (!upcoming.length) {
      await sendTelegram(
        `⚽ FOCI TIPPMESTER – ${today}\n\nMa már nincs további mérkőzés a lekért adatok között.`
      );

      return res.status(200).send("Nincs további mai mérkőzés.");
    }

    const from = dateInBudapest(
      new Date(Date.now() - 45 * 24 * 60 * 60 * 1000)
    );

    const historyCache = new Map();

    async function getHistory(teamId) {
      if (historyCache.has(teamId)) {
        return historyCache.get(teamId);
      }

      const history = await api(
        `/fixtures/between/${from}/${today}/${teamId}?include=participants;scores;statistics&per_page=50`
      );

      const completed = history
        .filter(f => getMatchGoals(f) !== null)
        .sort((a, b) =>
          (b.starting_at_timestamp || 0) -
          (a.starting_at_timestamp || 0)
        )
        .slice(0, 5);

      historyCache.set(teamId, completed);
      return completed;
    }

    const messages = [];

    for (const fixture of upcoming) {
      const homeId = getTeamId(fixture, "home");
      const awayId = getTeamId(fixture, "away");

      const homeName = getTeamName(fixture, "home");
      const awayName = getTeamName(fixture, "away");

      const [homeHistory, awayHistory] = await Promise.all([
        getHistory(homeId),
        getHistory(awayId)
      ]);

      const homeScores = homeHistory.map(f => {
        const score = getMatchGoals(f);
        const home = getTeamId(f, "home") === homeId;
        return home
          ? { scored: score.homeGoals, conceded: score.awayGoals }
          : { scored: score.awayGoals, conceded: score.homeGoals };
      });

      const awayScores = awayHistory.map(f => {
        const score = getMatchGoals(f);
        const home = getTeamId(f, "home") === awayId;
        return home
          ? { scored: score.homeGoals, conceded: score.awayGoals }
          : { scored: score.awayGoals, conceded: score.homeGoals };
      });

      const homeScored = average(homeScores.map(x => x.scored));
      const homeConceded = average(homeScores.map(x => x.conceded));
      const awayScored = average(awayScores.map(x => x.scored));
      const awayConceded = average(awayScores.map(x => x.conceded));

      const kickoff = new Intl.DateTimeFormat("hu-HU", {
        timeZone: "Europe/Budapest",
        hour: "2-digit",
        minute: "2-digit"
      }).format(new Date(Number(fixture.starting_at_timestamp) * 1000));

      let message =
        `⚽ FOCI TIPPMESTER – ${today}\n\n` +
        `⚽ ${homeName} – ${awayName}\n` +
        `🕒 ${kickoff}\n\n`;

      if (
        homeScores.length >= 3 &&
        awayScores.length >= 3 &&
        homeScored !== null &&
        awayScored !== null &&
        homeConceded !== null &&
        awayConceded !== null
      ) {
        const expectedHome = Math.max(
          0.15,
          (homeScored + awayConceded) / 2
        );

        const expectedAway = Math.max(
          0.15,
          (awayScored + homeConceded) / 2
        );

        const predictions = estimate(expectedHome, expectedAway);

        const outcomes = [
          { name: "Hazai győzelem", value: predictions.homeWin },
          { name: "Döntetlen", value: predictions.draw },
          { name: "Vendég győzelem", value: predictions.awayWin }
        ].sort((a, b) => b.value - a.value);

        message +=
          `📊 Utolsó mérkőzések alapján:\n` +
          `Hazai átlag: ${homeScored.toFixed(2)} lőtt, ${homeConceded.toFixed(2)} kapott gól\n` +
          `Vendég átlag: ${awayScored.toFixed(2)} lőtt, ${awayConceded.toFixed(2)} kapott gól\n\n` +
          `⚽ Több mint 2,5 gól: ${Math.round(predictions.over25 * 100)}%\n` +
          `🎯 Mindkét csapat gólt szerez: ${Math.round(predictions.btts * 100)}%\n` +
          `🏆 1X2 becslés: ${outcomes[0].name} (${Math.round(outcomes[0].value * 100)}%)\n`;
      } else {
        message +=
          `📊 Nincs elegendő korábbi mérkőzés a megbízható gólbecsléshez.\n`;
      }

      // Szöglet: 34-es statisztikatípus.
      // Lapok: sárga 84, piros 83, második sárga 85.
      const allHistory = new Map();

      [...homeHistory, ...awayHistory].forEach(f => {
        if (f.id) allHistory.set(f.id, f);
      });

      const cornerValues = [];
      const cardValues = [];

      for (const oldFixture of allHistory.values()) {
        const corners = getStatisticTotal(oldFixture, [34]);
        const cards = getStatisticTotal(oldFixture, [83, 84, 85]);

        if (corners !== null) cornerValues.push(corners);
        if (cards !== null) cardValues.push(cards);
      }

      message += "\n";

      if (cornerValues.length >= 3) {
        message +=
          `🚩 Korábbi meccsek átlagos összes szöglete: ${average(cornerValues).toFixed(1)} (${cornerValues.length} meccs alapján)\n`;
      } else {
        message +=
          `🚩 Szögletadat: nincs elegendő ellenőrzött adat.\n`;
      }

      if (cardValues.length >= 3) {
        message +=
          `🟨 Korábbi meccsek átlagos összes lapja: ${average(cardValues).toFixed(1)} (${cardValues.length} meccs alapján)\n`;
      } else {
        message +=
          `🟨 Lapadat: nincs elegendő ellenőrzött adat.\n`;
      }

      message +=
        `\nKockázat: becslés, nem biztos tipp.\n\n` +
        `ℹ️ A becslések korábbi mérkőzésekből származnak. Nem garantálnak nyereményt.`;

      messages.push(message);
    }

    await sendTelegram(messages.join("\n\n━━━━━━━━━━━━━━\n\n"));

    return res.status(200).send("A napi elemzés elküldve.");
  } catch (error) {
    console.error("Foci Tippmester hiba:", error);
    return res.status(500).send("Hiba történt az elemzés során. Ellenőrizd a Vercel naplóit.");
  }
}
