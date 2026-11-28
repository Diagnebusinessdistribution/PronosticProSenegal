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
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
  }
  const response = await fetch(url, { headers: { "x-apisports-key": apiKey } });
  if (!response.ok) throw new Error(`API-Football a répondu HTTP ${response.status}`);
  const data = await response.json();
  if (data.errors && Object.keys(data.errors).length) throw new Error(JSON.stringify(data.errors));
  return data;
}

function dakarDate() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Dakar", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date());
  const get = (type) => parts.find((p) => p.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

app.get("/api/fixtures/today", async (_req, res) => {
  try {
    const date = dakarDate();
    const data = await footballRequest("fixtures", { date, timezone: "Africa/Dakar" });
    res.json({ date, timezone: "Africa/Dakar", response: data.response || [] });
  } catch (error) { res.status(502).json({ error: error.message }); }
});

app.get("/api/fixtures/live", async (_req, res) => {
  try {
    const data = await footballRequest("fixtures", { live: "all", timezone: "Africa/Dakar" });
    res.json({ timezone: "Africa/Dakar", response: data.response || [] });
  } catch (error) { res.status(502).json({ error: error.message }); }
});

app.get("/api/fixtures/:id", async (req, res) => {
  try {
    const data = await footballRequest("fixtures", { id: req.params.id, timezone: "Africa/Dakar" });
    res.json(data.response?.[0] || null);
  } catch (error) { res.status(502).json({ error: error.message }); }
});

app.get("/api/standings", async (req, res) => {
  try {
    const { league, season } = req.query;
    if (!league || !season) return res.status(400).json({ error: "Paramètres league et season requis." });
    const data = await footballRequest("standings", { league, season });
    res.json(data.response || []);
  } catch (error) { res.status(502).json({ error: error.message }); }
});

app.listen(port, () => console.log(`Pronostic Pro Sénégal API démarrée sur le port ${port}`));
