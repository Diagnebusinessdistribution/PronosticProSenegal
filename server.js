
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

// DATE DU SÉNÉGAL
function dakarDate() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Dakar",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());

  const get = type => parts.find(p => p.type === type)?.value;

  return `${get("year")}-${get("month")}-${get("day")}`;
}

function espnDate(date) {
  return date.replaceAll("-", "");
}

// REQUÊTE ESPN
async function espnRequest(league, date) {
  const url = `${ESPN}/${league}/scoreboard?dates=${espnDate(date)}`;

  const response = await fetch(url, {
    headers: {
      "User-Agent": "PronosticProSenegal/1.0",
      "Accept": "application/json"
    },
    signal: AbortSignal.timeout(15000)
  });

  if (!response.ok) {
    throw new Error(`ESPN ${league}: HTTP ${response.status}`);
  }

  return response.json();
}

// CONVERSION DES SCORES
function parseScore(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  if (typeof value === "object") {
    value = value.value ?? value.displayValue ?? null;
  }

  if (value === null || value === undefined || value === "") {
    return null;
  }

  const score = Number(value);

  return Number.isFinite(score) ? score : null;
}

// STATUT DES MATCHS
function getMatchStatus(event) {
  const status = event.status?.type || {};
  const state = String(status.state || "").toLowerCase();
  const name = String(status.name || "").toLowerCase();

  if (
    status.completed === true ||
    state === "post" ||
    name.includes("final")
  ) {
    return "FT";
  }

  if (state === "in" || state === "live") {
    return "LIVE";
  }

  return "NS";
}

// NORMALISATION DES MATCHS
function normalizeEvent(event, league) {
  const competition = event.competitions?.[0];
  const competitors = competition?.competitors || [];

  const home = competitors.find(c => c.homeAway === "home");
  const away = competitors.find(c => c.homeAway === "away");

  if (!home || !away) return null;

  const matchStatus = getMatchStatus(event);

  return {
    fixture: {
      id: String(event.id),
      date: event.date,
      timezone: "Africa/Dakar",

      status: {
        short: matchStatus,
        long:
          event.status?.type?.detail ||
          event.status?.type?.description ||
          event.status?.type?.name ||
          "Programmé",
        elapsed: event.status?.displayClock || null,
        completed: matchStatus === "FT"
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
        winner: home.winner === true
      },

      away: {
        id: String(away.team?.id || ""),
        name: away.team?.displayName || away.team?.name || "",
        logo: away.team?.logo || "",
        winner: away.winner === true
      }
    },

    goals: {
      home: parseScore(home.score),
      away: parseScore(away.score)
    },

    league: {
      id: league.code,
      name: league.name,
      country: league.country,
      logo: ""
    }
  };
}

// RÉCUPÉRATION DES MATCHS
async function getFixturesForDate(date) {
  const results = await Promise.allSettled(
    LEAGUES.map(async league => {
      const data = await espnRequest(league.code, date);

      return (data.events || [])
        .map(event => normalizeEvent(event, league))
        .filter(Boolean);
    })
  );

  const matches = [];

  results.forEach((result, index) => {
    if (result.status === "fulfilled") {
      matches.push(...result.value);
    } else {
      console.error(
        `Erreur ${LEAGUES[index].name}:`,
        result.reason?.message
      );
    }
  });

  return matches.sort(
    (a, b) => new Date(a.fixture.date) - new Date(b.fixture.date)
  );
}

// SANTÉ DU SERVEUR
app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    service: "Pronostic Pro Sénégal API",
    source: "ESPN public data",
    keyRequired: false,
    timezone: "Africa/Dakar"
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
      results: matches.length,
      response: matches
    });
  } catch (error) {
    console.error(error);
    res.status(502).json({ error: error.message });
  }
});

// MATCHS EN DIRECT
app.get("/api/fixtures/live", async (_req, res) => {
  try {
    const matches = await getFixturesForDate(dakarDate());

    const live = matches.filter(
      m => m.fixture.status.short === "LIVE"
    );

    res.json({
      timezone: "Africa/Dakar",
      response: live
    });
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});

// MATCHS TERMINÉS AVEC SCORES
app.get("/api/fixtures/finished", async (_req, res) => {
  try {
    const date = dakarDate();
    const matches = await getFixturesForDate(date);

    const finished = matches.filter(
      m => m.fixture.status.short === "FT"
    );

    res.json({
      date,
      timezone: "Africa/Dakar",
      total: finished.length,
      response: finished
    });
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});

// MATCHS TERMINÉS SANS RÉSULTAT
app.get("/api/fixtures/missing-results", async (_req, res) => {
  try {
    const matches = await getFixturesForDate(dakarDate());

    const missing = matches.filter(m =>
      m.fixture.status.short === "FT" &&
      (m.goals.home === null || m.goals.away === null)
    );

    res.json({
      date: dakarDate(),
      total: missing.length,
      response: missing
    });
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});

// DÉTAIL D'UN MATCH
app.get("/api/fixtures/:id", async (req, res) => {
  try {
    const matches = await getFixturesForDate(dakarDate());

    const match = matches.find(
      m => m.fixture.id === req.params.id
    );

    if (!match) {
      return res.status(404).json({
        error: "Match introuvable pour aujourd'hui."
      });
    }

    res.json(match);
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});

// CLASSEMENTS ESPN
app.get("/api/standings", async (req, res) => {
  try {
    const league = req.query.league;

    if (!league) {
      return res.status(400).json({
        error: "Paramètre league requis."
      });
    }

    const allowed = LEAGUES.some(l => l.code === league);

    if (!allowed) {
      return res.status(400).json({
        error: "Championnat non autorisé."
      });
    }

    const response = await fetch(`${ESPN}/${league}/standings`, {
      signal: AbortSignal.timeout(15000)
    });

    if (!response.ok) {
      throw new Error(`ESPN HTTP ${response.status}`);
    }

    res.json(await response.json());
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});

// ==========================================
// PRONOSTICS DYNAMIQUES
// ==========================================

function poisson(lambda, goals) {
  let p = Math.exp(-lambda);

  for (let i = 1; i <= goals; i++) {
    p *= lambda / i;
  }

  return p;
}

function percent(value) {
  return Math.round(value * 1000) / 10;
}

// CACHE DE L'HISTORIQUE
const historyCache = new Map();
const HISTORY_CACHE_DURATION = 30 * 60 * 1000;

// DATE ESPN
function formatESPNDate(date) {
  return date.toISOString().slice(0, 10).replaceAll("-", "");
}

// HISTORIQUE DES 45 DERNIERS JOURS
async function getLeagueHistory(leagueCode) {
  const cached = historyCache.get(leagueCode);

  if (cached && Date.now() - cached.time < HISTORY_CACHE_DURATION) {
    return cached.matches;
  }

  const end = new Date();
  const start = new Date();
  start.setDate(start.getDate() - 45);

  const url =
    `${ESPN}/${leagueCode}/scoreboard?dates=` +
    `${formatESPNDate(start)}-${formatESPNDate(end)}`;

  const response = await fetch(url, {
    headers: {
      "User-Agent": "PronosticProSenegal/1.0",
      "Accept": "application/json"
    },
    signal: AbortSignal.timeout(20000)
  });

  if (!response.ok) {
    throw new Error(`Historique ESPN indisponible (${leagueCode})`);
  }

  const data = await response.json();

  const matches = (data.events || [])
    .map(event => {
      const competition = event.competitions?.[0];
      const competitors = competition?.competitors || [];

      const home = competitors.find(c => c.homeAway === "home");
      const away = competitors.find(c => c.homeAway === "away");

      if (!home || !away) return null;

      const status = event.status?.type || {};

      const completed =
        status.completed === true ||
        status.state === "post" ||
        String(status.name || "").toLowerCase().includes("final");

      if (!completed) return null;

      const homeGoals = parseScore(home.score);
      const awayGoals = parseScore(away.score);

      if (homeGoals === null || awayGoals === null) {
        return null;
      }

      return {
        id: String(event.id),
        date: event.date,

        homeId: String(home.team?.id || ""),
        homeName: home.team?.displayName || home.team?.name || "",
        homeGoals,

        awayId: String(away.team?.id || ""),
        awayName: away.team?.displayName || away.team?.name || "",
        awayGoals
      };
    })
    .filter(Boolean);

  historyCache.set(leagueCode, {
    time: Date.now(),
    matches
  });

  return matches;
}

// 5 DERNIERS MATCHS D'UNE ÉQUIPE
function getTeamRecentMatches(history, teamId) {
  return history
    .filter(match =>
      match.homeId === teamId || match.awayId === teamId
    )
    .sort((a, b) => new Date(b.date) - new Date(a.date))
    .slice(0, 5)
    .map(match => {
      const isHome = match.homeId === teamId;

      return {
        scored: isHome ? match.homeGoals : match.awayGoals,
        conceded: isHome ? match.awayGoals : match.homeGoals
      };
    });
}

// MOYENNE DES BUTS
function teamAverage(recent, type, fallback) {
  if (!recent.length) return fallback;

  const total = recent.reduce(
    (sum, match) => sum + match[type],
    0
  );

  return total / recent.length;
}

// LIMITATION DES BUTS ATTENDUS
function clampLambda(value) {
  return Math.max(0.20, Math.min(3.80, value));
}

// CALCUL DES BUTS ATTENDUS
function calculateExpectedGoals(history, match) {
  const homeRecent = getTeamRecentMatches(
    history,
    match.teams.home.id
  );

  const awayRecent = getTeamRecentMatches(
    history,
    match.teams.away.id
  );

  let leagueHomeGoals = 1.45;
  let leagueAwayGoals = 1.15;

  if (history.length > 0) {
    leagueHomeGoals =
      history.reduce((sum, m) => sum + m.homeGoals, 0) /
      history.length;

    leagueAwayGoals =
      history.reduce((sum, m) => sum + m.awayGoals, 0) /
      history.length;
  }

  const homeScored = teamAverage(
    homeRecent,
    "scored",
    leagueHomeGoals
  );

  const homeConceded = teamAverage(
    homeRecent,
    "conceded",
    leagueAwayGoals
  );

  const awayScored = teamAverage(
    awayRecent,
    "scored",
    leagueAwayGoals
  );

  const awayConceded = teamAverage(
    awayRecent,
    "conceded",
    leagueHomeGoals
  );

  const homeLambda = clampLambda(
    (homeScored * 0.45 +
      awayConceded * 0.35 +
      leagueHomeGoals * 0.20) *
      1.05
  );

  const awayLambda = clampLambda(
    (awayScored * 0.45 +
      homeConceded * 0.35 +
      leagueAwayGoals * 0.20) *
      0.95
  );

  return {
    homeLambda,
    awayLambda,
    homeMatches: homeRecent.length,
    awayMatches: awayRecent.length
  };
}

// PRONOSTIC D'UN MATCH
app.get("/api/predictions/:id", async (req, res) => {
  try {
    const matches = await getFixturesForDate(dakarDate());

    const match = matches.find(
      m => m.fixture.id === req.params.id
    );

    if (!match) {
      return res.status(404).json({
        error: "Match introuvable aujourd'hui."
      });
    }

    let history = [];

    try {
      history = await getLeagueHistory(match.league.id);
    } catch (historyError) {
      console.error(
        "Erreur historique :",
        historyError.message
      );
    }

    const expected = calculateExpectedGoals(history, match);

    const homeLambda = expected.homeLambda;
    const awayLambda = expected.awayLambda;

    let homeWin = 0;
    let draw = 0;
    let awayWin = 0;

    let over15 = 0;
    let under25 = 0;
    let btts = 0;

    let best = {
      home: 0,
      away: 0,
      probability: 0
    };

    const scores = [];

    // SCORES DE 0 À 6 BUTS
    for (let h = 0; h <= 6; h++) {
      for (let a = 0; a <= 6; a++) {
        const p =
          poisson(homeLambda, h) *
          poisson(awayLambda, a);

        if (h > a) homeWin += p;
        else if (h === a) draw += p;
        else awayWin += p;

        if (h + a >= 2) over15 += p;
        if (h + a <= 2) under25 += p;
        if (h > 0 && a > 0) btts += p;

        scores.push({
          score: `${h}-${a}`,
          probability: p
        });

        if (p > best.probability) {
          best = {
            home: h,
            away: a,
            probability: p
          };
        }
      }
    }

    scores.sort(
      (a, b) => b.probability - a.probability
    );

    res.json({
      fixtureId: match.fixture.id,
      teams: match.teams,
      league: match.league,

      prediction: {
        winner:
          homeWin >= draw && homeWin >= awayWin
            ? "1"
            : draw >= homeWin && draw >= awayWin
              ? "N"
              : "2",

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

        recentForm: {
          homeMatches: expected.homeMatches,
          awayMatches: expected.awayMatches,
          historyMatches: history.length
        },

        topScores: scores.slice(0, 5).map(s => ({
          score: s.score,
          probability: percent(s.probability)
        }))
      },

      reliability:
        history.length > 0
          ? "Pronostic calculé avec les résultats récents ESPN. Ce calcul reste une estimation."
          : "Historique indisponible : pronostic basé sur les moyennes du championnat."
    });

  } catch (error) {
    console.error("Erreur pronostic :", error);

    res.status(502).json({
      error: error.message
    });
  }
});

// ROUTE INCONNUE
app.use((_req, res) => {
  res.status(404).json({
    error: "Route introuvable."
  });
});

// DÉMARRAGE DU SERVEUR
app.listen(port, () => {
  console.log(
    `Pronostic Pro Sénégal API démarrée sur le port ${port}`
  );
});
