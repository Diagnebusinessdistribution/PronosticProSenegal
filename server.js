
const express = require("express");
const cors = require("cors");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 10000;

app.use(cors());
app.use(express.json());

const ESPN_BASE = "https://site.api.espn.com/apis/site/v2/sports/soccer";

const LEAGUES = [
  { id: "eng.1", name: "Premier League" },
  { id: "esp.1", name: "La Liga" },
  { id: "ita.1", name: "Serie A" },
  { id: "ger.1", name: "Bundesliga" },
  { id: "fra.1", name: "Ligue 1" },
  { id: "uefa.champions", name: "Champions League" },
  { id: "uefa.europa", name: "Europa League" },
  { id: "usa.1", name: "MLS" },
  { id: "por.1", name: "Liga Portugal" },
  { id: "ned.1", name: "Eredivisie" }
];

const historyCache = new Map();
const fixtureCache = new Map();

const HISTORY_TTL = 30 * 60 * 1000;
const FIXTURE_TTL = 60 * 1000;
const HISTORY_DAYS = 45;

// =====================================
// DATES
// =====================================

function dakarDate() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Dakar",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

function dateOffset(days) {
  const parts = dakarDate().split("-").map(Number);
  const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));

  date.setUTCDate(date.getUTCDate() - days);

  return date.toISOString().slice(0, 10);
}

function espnDate(date) {
  return String(date).replace(/-/g, "");
}

// =====================================
// REQUÊTES ESPN
// =====================================

async function espnRequest(league, date) {
  const url =
    `${ESPN_BASE}/${league}/scoreboard?dates=${espnDate(date)}&limit=100`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "PronosticProSenegal/1.0"
      }
    });

    if (!response.ok) {
      throw new Error(`ESPN HTTP ${response.status}`);
    }

    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

async function espnStandings(league) {
  const response = await fetch(
    `${ESPN_BASE}/${league}/standings`
  );

  if (!response.ok) {
    throw new Error(`ESPN HTTP ${response.status}`);
  }

  return response.json();
}

// =====================================
// STATUT ET SCORES
// =====================================

function parseScore(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  const number = Number(value);

  return Number.isFinite(number) && number >= 0
    ? number
    : null;
}

function matchStatus(event) {
  const status = event.status?.type || {};
  const state = String(status.state || "").toLowerCase();
  const name = String(status.name || "").toLowerCase();

  if (
    status.completed === true ||
    state === "post" ||
    name.includes("final")
  ) {
    return "finished";
  }

  if (
    state === "in" ||
    name.includes("progress") ||
    name.includes("live") ||
    name.includes("half")
  ) {
    return "live";
  }

  return "scheduled";
}

// =====================================
// NORMALISATION DES MATCHS
// =====================================

function normalizeEvent(event, league) {
  const competition = event.competitions?.[0];
  const competitors = competition?.competitors || [];

  const home = competitors.find(
    team => team.homeAway === "home"
  );

  const away = competitors.find(
    team => team.homeAway === "away"
  );

  if (!home || !away) return null;

  const status = matchStatus(event);

  const homeScore = parseScore(home.score);
  const awayScore = parseScore(away.score);

  const homeTeam = {
    id: String(home.team?.id || ""),
    name: home.team?.displayName || home.team?.name || "Domicile",
    shortName: home.team?.shortDisplayName || "",
    logo: home.team?.logo || ""
  };

  const awayTeam = {
    id: String(away.team?.id || ""),
    name: away.team?.displayName || away.team?.name || "Extérieur",
    shortName: away.team?.shortDisplayName || "",
    logo: away.team?.logo || ""
  };

  return {
    id: String(event.id),
    date: event.date,
    timestamp: event.date,
    name: event.name || "",
    shortName: event.shortName || "",

    league: {
      id: league.id,
      name: league.name
    },

    home: {
      ...homeTeam,
      score: homeScore
    },

    away: {
      ...awayTeam,
      score: awayScore
    },

    homeTeam,
    awayTeam,

    homeScore,
    awayScore,

    score: {
      home: homeScore,
      away: awayScore
    },

    status,
    completed: status === "finished",

    statusText:
      event.status?.type?.shortDetail ||
      event.status?.type?.detail ||
      "",

    clock: event.status?.displayClock || "",
    venue: competition?.venue?.fullName || "",

    result:
      status === "finished" &&
      homeScore !== null &&
      awayScore !== null
        ? `${homeScore}-${awayScore}`
        : null
  };
}

// =====================================
// MATCHS D'UNE JOURNÉE
// =====================================

async function getFixturesForDate(date) {
  const cached = fixtureCache.get(date);

  if (cached && Date.now() - cached.time < FIXTURE_TTL) {
    return cached.matches;
  }

  const results = await Promise.allSettled(
    LEAGUES.map(async league => {
      const data = await espnRequest(league.id, date);

      return (data.events || [])
        .map(event => normalizeEvent(event, league))
        .filter(Boolean);
    })
  );

  const matches = [];

  for (const result of results) {
    if (result.status === "fulfilled") {
      matches.push(...result.value);
    } else {
      console.error(
        "Erreur championnat :",
        result.reason?.message || result.reason
      );
    }
  }

  matches.sort(
    (a, b) => new Date(a.date) - new Date(b.date)
  );

  fixtureCache.set(date, {
    time: Date.now(),
    matches
  });

  return matches;
}

// =====================================
// MATCHS RÉCENTS
// =====================================

async function getRecentFixtures(days = 7) {
  const dates = [];

  for (let i = 0; i < days; i++) {
    dates.push(dateOffset(i));
  }

  const allMatches = [];

  for (let i = 0; i < dates.length; i += 4) {
    const batch = dates.slice(i, i + 4);

    const results = await Promise.allSettled(
      batch.map(date => getFixturesForDate(date))
    );

    for (const result of results) {
      if (result.status === "fulfilled") {
        allMatches.push(...result.value);
      }
    }
  }

  const unique = new Map();

  for (const match of allMatches) {
    unique.set(match.id, match);
  }

  return [...unique.values()];
}

async function findFixture(id) {
  const today = await getFixturesForDate(dakarDate());

  let match = today.find(
    item => item.id === String(id)
  );

  if (match) return match;

  const recent = await getRecentFixtures(7);

  match = recent.find(
    item => item.id === String(id)
  );

  return match || null;
}

// =====================================
// HISTORIQUE DES 45 DERNIERS JOURS
// =====================================

async function getLeagueHistory(leagueCode) {
  const cached = historyCache.get(leagueCode);

  if (
    cached &&
    Date.now() - cached.time < HISTORY_TTL
  ) {
    return cached.matches;
  }

  const dates = [];

  for (let i = 1; i <= HISTORY_DAYS; i++) {
    dates.push(dateOffset(i));
  }

  const allMatches = [];
  const seen = new Set();

  // Requêtes par groupes pour éviter de surcharger ESPN.
  for (let i = 0; i < dates.length; i += 7) {
    const batch = dates.slice(i, i + 7);

    const results = await Promise.allSettled(
      batch.map(date => espnRequest(leagueCode, date))
    );

    for (const result of results) {
      if (result.status !== "fulfilled") {
        continue;
      }

      const data = result.value;

      for (const event of data.events || []) {
        const eventId = String(event.id);

        if (seen.has(eventId)) continue;
        seen.add(eventId);

        if (matchStatus(event) !== "finished") {
          continue;
        }

        const competition = event.competitions?.[0];
        const competitors = competition?.competitors || [];

        const home = competitors.find(
          team => team.homeAway === "home"
        );

        const away = competitors.find(
          team => team.homeAway === "away"
        );

        if (!home || !away) continue;

        const homeGoals = parseScore(home.score);
        const awayGoals = parseScore(away.score);

        if (
          homeGoals === null ||
          awayGoals === null
        ) {
          continue;
        }

        const homeId = String(home.team?.id || "");
        const awayId = String(away.team?.id || "");

        if (!homeId || !awayId) continue;

        allMatches.push({
          id: eventId,
          date: event.date,

          homeId,
          homeName:
            home.team?.displayName ||
            home.team?.name ||
            "",

          homeGoals,

          awayId,
          awayName:
            away.team?.displayName ||
            away.team?.name ||
            "",

          awayGoals
        });
      }
    }
  }

  allMatches.sort(
    (a, b) => new Date(b.date) - new Date(a.date)
  );

  historyCache.set(leagueCode, {
    time: Date.now(),
    matches: allMatches
  });

  console.log(
    `Historique ${leagueCode} : ${allMatches.length} résultats sur ${HISTORY_DAYS} jours`
  );

  return allMatches;
}

// =====================================
// FORME RÉCENTE DES ÉQUIPES
// =====================================

function getTeamRecentMatches(history, teamId) {
  if (!teamId) return [];

  return history
    .filter(match =>
      match.homeId === String(teamId) ||
      match.awayId === String(teamId)
    )
    .sort(
      (a, b) => new Date(b.date) - new Date(a.date)
    )
    .slice(0, 5);
}

function teamAverage(matches, teamId) {
  let scored = 0;
  let conceded = 0;
  let wins = 0;
  let draws = 0;
  let losses = 0;

  for (const match of matches) {
    const isHome =
      match.homeId === String(teamId);

    const goalsFor = isHome
      ? match.homeGoals
      : match.awayGoals;

    const goalsAgainst = isHome
      ? match.awayGoals
      : match.homeGoals;

    scored += goalsFor;
    conceded += goalsAgainst;

    if (goalsFor > goalsAgainst) {
      wins++;
    } else if (goalsFor === goalsAgainst) {
      draws++;
    } else {
      losses++;
    }
  }

  const played = matches.length;

  return {
    played,
    scored: played ? scored / played : 0,
    conceded: played ? conceded / played : 0,
    wins,
    draws,
    losses
  };
}

// =====================================
// CALCUL DES BUTS ATTENDUS
// =====================================

function clampLambda(value) {
  return Math.max(
    0.15,
    Math.min(4.5, value)
  );
}

// Réduit l'influence des petits échantillons.
function smoothFactor(value, baseline, played) {
  if (!played || baseline <= 0) {
    return 1;
  }

  const weight = played / (played + 3);
  const ratio = value / baseline;

  return 1 + (ratio - 1) * weight;
}

function calculateExpectedGoals(
  history,
  homeId,
  awayId
) {
  const homeMatches = getTeamRecentMatches(
    history,
    homeId
  );

  const awayMatches = getTeamRecentMatches(
    history,
    awayId
  );

  const homeStats = teamAverage(
    homeMatches,
    homeId
  );

  const awayStats = teamAverage(
    awayMatches,
    awayId
  );

  const totalHomeGoals = history.reduce(
    (sum, match) => sum + match.homeGoals,
    0
  );

  const totalAwayGoals = history.reduce(
    (sum, match) => sum + match.awayGoals,
    0
  );

  const count = history.length;

  // Moyennes réelles du championnat.
  const leagueHome = count
    ? totalHomeGoals / count
    : 1.45;

  const leagueAway = count
    ? totalAwayGoals / count
    : 1.15;

  // Facteurs propres à chaque équipe.
  const homeAttack = smoothFactor(
    homeStats.scored,
    leagueHome,
    homeStats.played
  );

  const homeDefense = smoothFactor(
    homeStats.conceded,
    leagueAway,
    homeStats.played
  );

  const awayAttack = smoothFactor(
    awayStats.scored,
    leagueAway,
    awayStats.played
  );

  const awayDefense = smoothFactor(
    awayStats.conceded,
    leagueHome,
    awayStats.played
  );

  let homeLambda =
    leagueHome *
    homeAttack *
    awayDefense;

  let awayLambda =
    leagueAway *
    awayAttack *
    homeDefense;

  homeLambda = clampLambda(homeLambda);
  awayLambda = clampLambda(awayLambda);

  return {
    home: homeLambda,
    away: awayLambda,

    homeMatches,
    awayMatches,

    homeStats,
    awayStats,

    historyMatches: count,

    leagueAverage: {
      home: Math.round(leagueHome * 100) / 100,
      away: Math.round(leagueAway * 100) / 100
    }
  };
}

// =====================================
// POISSON
// =====================================

function factorial(n) {
  let value = 1;

  for (let i = 2; i <= n; i++) {
    value *= i;
  }

  return value;
}

function poisson(lambda, goals) {
  return (
    Math.exp(-lambda) *
    Math.pow(lambda, goals) /
    factorial(goals)
  );
}

function percent(value) {
  return Math.round(value * 1000) / 10;
}

// =====================================
// PRONOSTIC INDIVIDUEL
// =====================================

function calculatePrediction(
  homeLambda,
  awayLambda
) {
  const maxGoals = 10;

  let homeWin = 0;
  let draw = 0;
  let awayWin = 0;

  let over15 = 0;
  let under25 = 0;
  let over25 = 0;

  let bttsYes = 0;
  let total = 0;

  const scores = [];

  for (let home = 0; home <= maxGoals; home++) {
    for (let away = 0; away <= maxGoals; away++) {
      const probability =
        poisson(homeLambda, home) *
        poisson(awayLambda, away);

      total += probability;

      if (home > away) {
        homeWin += probability;
      } else if (home === away) {
        draw += probability;
      } else {
        awayWin += probability;
      }

      if (home + away >= 2) {
        over15 += probability;
      }

      if (home + away <= 2) {
        under25 += probability;
      }

      if (home + away >= 3) {
        over25 += probability;
      }

      if (home > 0 && away > 0) {
        bttsYes += probability;
      }

      scores.push({
        score: `${home}-${away}`,
        probability
      });
    }
  }

  const normalize = value =>
    total > 0 ? value / total : 0;

  homeWin = normalize(homeWin);
  draw = normalize(draw);
  awayWin = normalize(awayWin);

  over15 = normalize(over15);
  under25 = normalize(under25);
  over25 = normalize(over25);

  bttsYes = normalize(bttsYes);

  scores.sort(
    (a, b) => b.probability - a.probability
  );

  const topScores = scores
    .slice(0, 5)
    .map(item => ({
      score: item.score,
      probability: percent(
        normalize(item.probability)
      )
    }));

  const winner =
    homeWin >= draw && homeWin >= awayWin
      ? "1"
      : draw >= homeWin && draw >= awayWin
      ? "N"
      : "2";

  return {
    winner,

    probabilities: {
      homeWin: percent(homeWin),
      draw: percent(draw),
      awayWin: percent(awayWin)
    },

    homeWin: percent(homeWin),
    draw: percent(draw),
    awayWin: percent(awayWin),

    exactScore: topScores[0]?.score || null,

    exactScoreProbability:
      topScores[0]?.probability || 0,

    goals: {
      over15: percent(over15),
      under25: percent(under25),
      over25: percent(over25)
    },

    over15: percent(over15),
    under25: percent(under25),
    over25: percent(over25),

    btts: {
      yes: percent(bttsYes),
      no: percent(1 - bttsYes)
    },

    expectedGoals: {
      home: Math.round(homeLambda * 100) / 100,
      away: Math.round(awayLambda * 100) / 100
    },

    topScores
  };
}

// =====================================
// ROUTE SANTÉ
// =====================================

app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    status: "online",
    app: "Pronostic Pro Sénégal",
    date: dakarDate(),
    timestamp: new Date().toISOString()
  });
});

// =====================================
// MATCHS DU JOUR
// =====================================

app.get("/api/fixtures/today", async (req, res) => {
  try {
    const date = dakarDate();
    const matches = await getFixturesForDate(date);

    res.json({
      success: true,
      date,
      results: matches.length,
      matches
    });
  } catch (error) {
    console.error(error);

    res.status(500).json({
      success: false,
      error: "Impossible de récupérer les matchs du jour"
    });
  }
});

// =====================================
// MATCHS EN DIRECT
// =====================================

app.get("/api/fixtures/live", async (req, res) => {
  try {
    const matches = await getFixturesForDate(dakarDate());

    const live = matches.filter(
      match => match.status === "live"
    );

    res.json({
      success: true,
      results: live.length,
      matches: live
    });
  } catch (error) {
    console.error(error);

    res.status(500).json({
      success: false,
      error: "Erreur de récupération des matchs en direct"
    });
  }
});

// =====================================
// MATCHS TERMINÉS
// =====================================

app.get("/api/fixtures/finished", async (req, res) => {
  try {
    const matches = await getRecentFixtures(7);

    const finished = matches
      .filter(match => match.status === "finished")
      .sort(
        (a, b) => new Date(b.date) - new Date(a.date)
      );

    res.json({
      success: true,
      results: finished.length,
      matches: finished
    });
  } catch (error) {
    console.error(error);

    res.status(500).json({
      success: false,
      error: "Erreur de récupération des matchs terminés"
    });
  }
});

// =====================================
// RÉSULTATS MANQUANTS
// =====================================

app.get("/api/fixtures/missing-results", async (req, res) => {
  try {
    const matches = await getRecentFixtures(7);

    const missing = matches.filter(match =>
      match.status === "finished" &&
      (
        match.homeScore === null ||
        match.awayScore === null
      )
    );

    res.json({
      success: true,
      results: missing.length,
      matches: missing
    });
  } catch (error) {
    console.error(error);

    res.status(500).json({
      success: false,
      error: "Erreur de récupération des résultats"
    });
  }
});

// =====================================
// UN MATCH PAR IDENTIFIANT
// =====================================

app.get("/api/fixtures/:id", async (req, res) => {
  try {
    const match = await findFixture(req.params.id);

    if (!match) {
      return res.status(404).json({
        success: false,
        error: "Match introuvable"
      });
    }

    res.json({
      success: true,
      match
    });
  } catch (error) {
    console.error(error);

    res.status(500).json({
      success: false,
      error: "Erreur de récupération du match"
    });
  }
});

// =====================================
// PRONOSTIC D'UN MATCH
// =====================================

app.get("/api/predictions/:id", async (req, res) => {
  try {
    const fixture = await findFixture(req.params.id);

    if (!fixture) {
      return res.status(404).json({
        success: false,
        error: "Match introuvable pour le pronostic"
      });
    }

    if (!fixture.home.id || !fixture.away.id) {
      return res.status(422).json({
        success: false,
        fixtureId: fixture.id,
        error: "Identifiants des équipes indisponibles"
      });
    }

    const history = await getLeagueHistory(
      fixture.league.id
    );

    const expected = calculateExpectedGoals(
      history,
      fixture.home.id,
      fixture.away.id
    );

    const prediction = calculatePrediction(
      expected.home,
      expected.away
    );

    prediction.recentForm = {
      homeMatches: expected.homeMatches.length,
      awayMatches: expected.awayMatches.length,
      historyMatches: expected.historyMatches,
      home: expected.homeStats,
      away: expected.awayStats
    };

    prediction.leagueAverage = expected.leagueAverage;

    let reliability;

    if (
      expected.homeMatches.length >= 3 &&
      expected.awayMatches.length >= 3
    ) {
      reliability =
        "Analyse basée sur les résultats récents des deux équipes.";
    } else if (
      expected.homeMatches.length > 0 &&
      expected.awayMatches.length > 0
    ) {
      reliability =
        "Historique partiel des deux équipes : prudence recommandée.";
    } else if (
      expected.homeMatches.length > 0 ||
      expected.awayMatches.length > 0
    ) {
      reliability =
        "Historique disponible pour une seule équipe : estimation moins fiable.";
    } else if (expected.historyMatches > 0) {
      reliability =
        "Moyennes du championnat utilisées : forme récente des équipes indisponible.";
    } else {
      reliability =
        "Historique ESPN indisponible : estimation générale, fiabilité faible.";
    }

    res.json({
      success: true,

      fixtureId: fixture.id,

      teams: {
        home: fixture.home,
        away: fixture.away
      },

      league: fixture.league,

      prediction,
      reliability,

      generatedAt: new Date().toISOString()
    });
  } catch (error) {
    console.error(
      "Erreur pronostic :",
      error
    );

    res.status(500).json({
      success: false,
      error: "Impossible de calculer le pronostic"
    });
  }
});

// =====================================
// CLASSEMENT
// =====================================

app.get("/api/standings", async (req, res) => {
  try {
    const league = req.query.league || "eng.1";

    const standings = await espnStandings(league);

    res.json({
      success: true,
      league,
      standings
    });
  } catch (error) {
    console.error(error);

    res.status(500).json({
      success: false,
      error: "Impossible de récupérer le classement"
    });
  }
});

// =====================================
// ROUTE INCONNUE
// =====================================

app.use((req, res) => {
  res.status(404).json({
    success: false,
    error: "Route API introuvable",
    path: req.path
  });
});

// =====================================
// DÉMARRAGE DU SERVEUR
// =====================================

app.listen(PORT, () => {
  console.log(
    `Pronostic Pro Sénégal démarré sur le port ${PORT}`
  );
});
