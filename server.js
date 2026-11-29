import express from "express";
import cors from "cors";
import dotenv from "dotenv";

dotenv.config();

const app = express();
const port = process.env.PORT || 3000;
const apiKey = process.env.APISPORTS_KEY;

app.use(cors({ origin: process.env.ALLOWED_ORIGIN || "*" }));
app.use(express.json());

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, service: "Pronostic Pro Sénégal API" });
});

async function footballRequest(path, params = {}) {
  if (!apiKey) throw new Error("Clé API absente sur le serveur.");

  const url = new URL(`https://v3.football.api-sports.io/${path}`);

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, String(value));
    }
  }

  const response = await fetch(url, {
    headers: { "x-apisports-key": apiKey }
  });

  if (!response.ok) {
    throw new Error(`API-Football HTTP ${response.status}`);
  }

  const data = await response.json();

  if (data.errors && Object.keys(data.errors).length) {
    throw new Error(JSON.stringify(data.errors));
  }

  return data;
}

function dakarDate() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Dakar",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());

  const get = (type) => parts.find((p) => p.type === type)?.value;

  return `${get("year")}-${get("month")}-${get("day")}`;
}

// MATCHS DU JOUR
app.get("/api/fixtures/today", async (_req, res) => {
  try {
    const date = dakarDate();

    const data = await footballRequest("fixtures", {
      date,
      timezone: "Africa/Dakar"
    });

    res.json({
      date,
      timezone: "Africa/Dakar",
      response: data.response || []
    });
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});

// MATCHS EN DIRECT
app.get("/api/fixtures/live", async (_req, res) => {
  try {
    const data = await footballRequest("fixtures", {
      live: "all",
      timezone: "Africa/Dakar"
    });

    res.json({
      timezone: "Africa/Dakar",
      response: data.response || []
    });
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});

// DÉTAIL D'UN MATCH
app.get("/api/fixtures/:id", async (req, res) => {
  try {
    const data = await footballRequest("fixtures", {
      id: req.params.id,
      timezone: "Africa/Dakar"
    });

    res.json(data.response?.[0] || null);
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});

// CLASSEMENTS
app.get("/api/standings", async (req, res) => {
  try {
    const { league, season } = req.query;

    if (!league || !season) {
      return res.status(400).json({
        error: "Paramètres league et season requis."
      });
    }

    const data = await footballRequest("standings", {
      league,
      season
    });

    res.json(data.response || []);
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});

// CALCUL POISSON
function poisson(lambda, goals) {
  let result = Math.exp(-lambda);

  for (let i = 1; i <= goals; i++) {
    result *= lambda / i;
  }

  return result;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function percentage(value) {
  return Math.round(value * 1000) / 10;
}

// STATISTIQUES DES 5 DERNIERS MATCHS
async function teamStats(teamId) {
  const data = await footballRequest("fixtures", {
    team: teamId,
    last: 5,
    timezone: "Africa/Dakar"
  });

  const matches = (data.response || []).filter((match) => {
    const status = match.fixture?.status?.short;
    return ["FT", "AET", "PEN"].includes(status);
  });

  let scored = 0;
  let conceded = 0;
  let played = 0;

  for (const match of matches) {
    const isHome = match.teams?.home?.id === teamId;
    const goalsFor = isHome
      ? match.goals?.home
      : match.goals?.away;
    const goalsAgainst = isHome
      ? match.goals?.away
      : match.goals?.home;

    if (
      typeof goalsFor === "number" &&
      typeof goalsAgainst === "number"
    ) {
      scored += goalsFor;
      conceded += goalsAgainst;
      played++;
    }
  }

  return {
    played,
    scoredAverage: played ? scored / played : 1.2,
    concededAverage: played ? conceded / played : 1.2
  };
}

// MOTEUR DE PRONOSTICS
async function generatePrediction(fixtureId) {
  const fixtureData = await footballRequest("fixtures", {
    id: fixtureId,
    timezone: "Africa/Dakar"
  });

  const match = fixtureData.response?.[0];

  if (!match) {
    throw new Error("Match introuvable.");
  }

  const homeTeam = match.teams.home;
  const awayTeam = match.teams.away;

  // Récupération des 5 derniers matchs des 2 équipes
  const [homeStats, awayStats] = await Promise.all([
    teamStats(homeTeam.id),
    teamStats(awayTeam.id)
  ]);

  // Moyennes offensives et défensives combinées
  let homeLambda =
    (homeStats.scoredAverage + awayStats.concededAverage) / 2;

  let awayLambda =
    (awayStats.scoredAverage + homeStats.concededAverage) / 2;

  // Petit avantage statistique à l'équipe qui joue à domicile
  homeLambda += 0.15;
  awayLambda -= 0.05;

  homeLambda = clamp(homeLambda, 0.15, 4);
  awayLambda = clamp(awayLambda, 0.15, 4);

  // Probabilités des scores de 0 à 6 buts
  const scoreMatrix = [];

  let homeWin = 0;
  let draw = 0;
  let awayWin = 0;
  let over15 = 0;
  let under25 = 0;
  let btts = 0;
  let bestScore = { home: 0, away: 0, probability: 0 };

  for (let h = 0; h <= 6; h++) {
    for (let a = 0; a <= 6; a++) {
      const probability =
        poisson(homeLambda, h) * poisson(awayLambda, a);

      scoreMatrix.push({
        home: h,
        away: a,
        probability
      });

      if (h > a) homeWin += probability;
      else if (h === a) draw += probability;
      else awayWin += probability;

      if (h + a >= 2) over15 += probability;
      if (h + a <= 2) under25 += probability;
      if (h > 0 && a > 0) btts += probability;

      if (probability > bestScore.probability) {
        bestScore = {
          home: h,
          away: a,
          probability
        };
      }
    }
  }

  // Probabilité du score le plus probable
  scoreMatrix.sort((a, b) => b.probability - a.probability);

  const totalSamples = homeStats.played + awayStats.played;

  return {
    fixtureId: match.fixture.id,
    date: match.fixture.date,
    timezone: "Africa/Dakar",

    teams: {
      home: {
        id: homeTeam.id,
        name: homeTeam.name,
        logo: homeTeam.logo
      },
      away: {
        id: awayTeam.id,
        name: awayTeam.name,
        logo: awayTeam.logo
      }
    },

    league: {
      name: match.league.name,
      country: match.league.country,
      logo: match.league.logo
    },

    prediction: {
      winner: homeWin >= draw && homeWin >= awayWin
        ? "1"
        : draw >= homeWin && draw >= awayWin
        ? "N"
        : "2",

      probabilities: {
        homeWin: percentage(homeWin),
        draw: percentage(draw),
        awayWin: percentage(awayWin)
      },

      exactScore: `${bestScore.home}-${bestScore.away}`,

      exactScoreProbability: percentage(bestScore.probability),

      goals: {
        over15: percentage(over15),
        under25: percentage(under25)
      },

      btts: {
        yes: percentage(btts),
        no: percentage(1 - btts)
      },

      expectedGoals: {
        home: Math.round(homeLambda * 100) / 100,
        away: Math.round(awayLambda * 100) / 100
      },

      topScores: scoreMatrix.slice(0, 5).map((score) => ({
        score: `${score.home}-${score.away}`,
        probability: percentage(score.probability)
      }))
    },

    statistics: {
      homeLastMatches: homeStats.played,
      homeGoalsAverage: Math.round(homeStats.scoredAverage * 100) / 100,
      homeConcededAverage: Math.round(homeStats.concededAverage * 100) / 100,

      awayLastMatches: awayStats.played,
      awayGoalsAverage: Math.round(awayStats.scoredAverage * 100) / 100,
      awayConcededAverage: Math.round(awayStats.concededAverage * 100) / 100
    },

    reliability: totalSamples >= 8
      ? "Statistiques récentes disponibles"
      : "Statistiques limitées : pronostic indicatif"
  };
}

// NOUVEAU : PRONOSTIC D'UN MATCH
app.get("/api/predictions/:id", async (req, res) => {
  try {
    const prediction = await generatePrediction(req.params.id);
    res.json(prediction);
  } catch (error) {
    res.status(502).json({
      error: "Impossible de calculer le pronostic.",
      details: error.message
    });
  }
});

// DÉMARRAGE
app.listen(port, () => {
  console.log(
    `Pronostic Pro Sénégal API démarrée sur le port ${port}`
  );
});
