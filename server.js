import express from "express";
import cors from "cors";
import dotenv from "dotenv";

dotenv.config();

const app = express();
const port = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

const ESPN = "https://site.api.espn.com/apis/site/v2/sports/soccer";

const LEAGUES = [
  { code: "eng.1", name: "Premier League", country: "Angleterre" },
  { code: "esp.1", name: "La Liga", country: "Espagne" },
  { code: "ita.1", name: "Serie A", country: "Italie" },
  { code: "ger.1", name: "Bundesliga", country: "Allemagne" },
  { code: "fra.1", name: "Ligue 1", country: "France" },
  { code: "uefa.champions", name: "Ligue des Champions", country: "Europe" },
  { code: "uefa.europa", name: "Europa League", country: "Europe" },
  { code: "usa.1", name: "MLS", country: "États-Unis" },
  { code: "por.1", name: "Liga Portugal", country: "Portugal" },
  { code: "ned.1", name: "Eredivisie", country: "Pays-Bas" }
];

function dakarDate() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Dakar",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());

  const get = (type) => parts.find(p => p.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function espnDate(date) {
  return date.replaceAll("-", "");
}

async function espnRequest(league, date) {
  const url = `${ESPN}/${league}/scoreboard?dates=${espnDate(date)}`;

  const response = await fetch(url, {
    headers: { "User-Agent": "PronosticProSenegal/1.0" }
  });

  if (!response.ok) {
    throw new Error(`ESPN ${league}: HTTP ${response.status}`);
  }

  return response.json();
}

function normalizeEvent(event, league) {
  const competition = event.competitions?.[0];
  const competitors = competition?.competitors || [];

  const home = competitors.find(c => c.homeAway === "home");
  const away = competitors.find(c => c.homeAway === "away");

  if (!home || !away) return null;

  const status = event.status?.type;

  return {
    fixture: {
      id: String(event.id),
      date: event.date,
      timezone: "Africa/Dakar",
      status: {
        short: status?.completed ? "FT" :
          status?.state === "in" ? "LIVE" : "NS",
        long: status?.description || status?.name || "Programmé"
      },
      venue: {
        name: competition?.venue?.fullName || "",
        city: competition?.venue?.address?.city || ""
      }
    },

    teams: {
      home: {
        id: String(home.team?.id || ""),
        name: home.team?.displayName || home.team?.name || "",
        logo: home.team?.logo || "",
        winner: home.winner || false
      },
      away: {
        id: String(away.team?.id || ""),
        name: away.team?.displayName || away.team?.name || "",
        logo: away.team?.logo || "",
        winner: away.winner || false
      }
    },

    goals: {
      home: home.score === undefined || home.score === "" ? null : Number(home.score),
      away: away.score === undefined || away.score === "" ? null : Number(away.score)
    },

    league: {
      id: league.code,
      name: league.name,
      country: league.country,
      logo: event.league?.logo || ""
    }
  };
}

async function getFixturesForDate(date) {
  const results = await Promise.allSettled(
    LEAGUES.map(async league => {
      const data = await espnRequest(league.code, date);
      return (data.events || [])
        .map(event => normalizeEvent(event, league))
        .filter(Boolean);
    })
  );

  return results
    .filter(result => result.status === "fulfilled")
    .flatMap(result => result.value)
    .sort((a, b) => new Date(a.fixture.date) - new Date(b.fixture.date));
}

// TEST DU SERVEUR
app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    service: "Pronostic Pro Sénégal API",
    source: "ESPN public data",
    keyRequired: false
  });
});

// MATCHS DU JOUR
app.get("/api/fixtures/today", async (_req, res) => {
  try {
    const date = dakarDate();
    const matches = await getFixturesForDate(date);

    res.json({
      date,
      timezone: "Africa/Dakar",
      response: matches
    });
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});

// MATCHS EN DIRECT
app.get("/api/fixtures/live", async (_req, res) => {
  try {
    const matches = await getFixturesForDate(dakarDate());
    const live = matches.filter(m => m.fixture.status.short === "LIVE");

    res.json({
      timezone: "Africa/Dakar",
      response: live
    });
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});

// DÉTAIL D'UN MATCH
app.get("/api/fixtures/:id", async (req, res) => {
  try {
    const date = dakarDate();
    const matches = await getFixturesForDate(date);
    const match = matches.find(m => m.fixture.id === req.params.id);

    if (match) return res.json(match);

    res.status(404).json({ error: "Match introuvable pour aujourd'hui." });
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});

// CLASSEMENTS ESPN
app.get("/api/standings", async (req, res) => {
  try {
    const league = req.query.league;

    if (!league) {
      return res.status(400).json({ error: "Paramètre league requis." });
    }

    const url = `${ESPN}/${league}/standings`;
    const response = await fetch(url);

    if (!response.ok) {
      throw new Error(`ESPN HTTP ${response.status}`);
    }

    res.json(await response.json());
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});

// PRONOSTIC INDICATIF
// Attention : ces estimations ne sont pas basées sur les 5 derniers matchs.
function poisson(lambda, goals) {
  let p = Math.exp(-lambda);
  for (let i = 1; i <= goals; i++) p *= lambda / i;
  return p;
}

function percent(value) {
  return Math.round(value * 1000) / 10;
}

app.get("/api/predictions/:id", async (req, res) => {
  try {
    const matches = await getFixturesForDate(dakarDate());
    const match = matches.find(m => m.fixture.id === req.params.id);

    if (!match) {
      return res.status(404).json({
        error: "Match introuvable aujourd'hui."
      });
    }

    // Moyennes générales provisoires : à améliorer avec les données historiques
    const homeLambda = 1.45;
    const awayLambda = 1.15;

    let homeWin = 0, draw = 0, awayWin = 0;
    let over15 = 0, under25 = 0, btts = 0;
    let best = { home: 0, away: 0, probability: 0 };
    const scores = [];

    for (let h = 0; h <= 6; h++) {
      for (let a = 0; a <= 6; a++) {
        const p = poisson(homeLambda, h) * poisson(awayLambda, a);

        if (h > a) homeWin += p;
        else if (h === a) draw += p;
        else awayWin += p;

        if (h + a >= 2) over15 += p;
        if (h + a <= 2) under25 += p;
        if (h > 0 && a > 0) btts += p;

        scores.push({ score: `${h}-${a}`, probability: p });

        if (p > best.probability) {
          best = { home: h, away: a, probability: p };
        }
      }
    }

    scores.sort((a, b) => b.probability - a.probability);

    res.json({
      fixtureId: match.fixture.id,
      teams: match.teams,
      league: match.league,
      prediction: {
        winner: homeWin >= draw && homeWin >= awayWin
          ? "1" : draw >= homeWin && draw >= awayWin ? "N" : "2",
        probabilities: {
          homeWin: percent(homeWin),
          draw: percent(draw),
          awayWin: percent(awayWin)
        },
        exactScore: `${best.home}-${best.away}`,
        exactScoreProbability: percent(best.probability),
        goals: {
          over15: percent(over15),
          under25: percent(under25)
        },
        btts: {
          yes: percent(btts),
          no: percent(1 - btts)
        },
        expectedGoals: {
          home: homeLambda,
          away: awayLambda
        },
        topScores: scores.slice(0, 5).map(s => ({
          score: s.score,
          probability: percent(s.probability)
        }))
      },
      reliability: "Estimation provisoire : statistiques récentes non intégrées."
    });
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});

app.listen(port, () => {
  console.log(`Pronostic Pro Sénégal API démarrée sur le port ${port}`);
});
