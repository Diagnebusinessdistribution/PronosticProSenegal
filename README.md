# Pronostic Pro Sénégal API Starter

Node.js / Express backend proxy for API-Football. The API key is stored server-side in `APISPORTS_KEY`.

## Routes
- `GET /api/health` — service health
- `GET /api/fixtures/today` — today's fixtures in Dakar timezone
- `GET /api/fixtures/live` — live fixtures
- `GET /api/fixtures/:id` — fixture details
- `GET /api/standings?league=ID&season=YEAR` — league standings

## Local run
1. Install Node.js 18 or newer.
2. `npm install`
3. Copy `.env.example` to `.env` and enter your API-Football key in `.env`.
4. `npm start`
5. Test `http://localhost:3000/api/health`

Never commit `.env` or expose your API key in Android app code.
