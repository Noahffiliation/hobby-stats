<h1 align="center">Hobby Stats</h1>

## Table of Contents

- [About](#about)
- [Getting Started](#getting_started)
- [Built Using](#built_using)
- [Authors](#authors)

## About <a name = "about"></a>

Personal dashboard and stats tracker that aggregates data from media and hobby platforms including Trakt.tv, Backloggd, MyAnimeList, MyDramaList, and Last.fm — built with pure HTML5, CSS3, and zero-dependency Vanilla JavaScript.

## Getting Started <a name = "getting_started"></a>

Run locally with Node.js (zero runtime npm dependencies):

```bash
npm run dev
```

Or run with Docker:

```bash
docker compose up --build
```

Deploy directly to Vercel with zero build step (`public/` static pages + `api/*.js` Web-standard serverless functions).

### Trakt OAuth (Full Watchlist)

Trakt limits unauthenticated public watchlist requests to the 25 newest combined items (`X-Visitor-Depth: 25`). To fetch your full movie and TV watchlists with automatic 24-hour token rotation across Vercel and local/Docker:

1. Add `TRAKT_API_KEY`, `TRAKT_CLIENT_SECRET`, and Upstash/Vercel KV REST credentials (`UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`, or `KV_REST_API_URL` + `KV_REST_API_TOKEN`) to `.env` / `.env.local` and your Vercel project settings.
2. Run the one-time device login script to authorize your Trakt account and seed KV:

```bash
npm run trakt:auth
```

## Built Using <a name = "built_using"></a>

- [HTML5](https://developer.mozilla.org/en-US/docs/Web/HTML)
- [CSS3](https://developer.mozilla.org/en-US/docs/Web/CSS)
- [JavaScript (ES Modules)](https://developer.mozilla.org/en-US/docs/Web/JavaScript)
- [Node.js](https://nodejs.org/)
- [Vercel](https://vercel.com) & [Docker](https://www.docker.com/)

## Authors <a name = "authors"></a>

- [@Noahffiliation](https://github.com/Noahffiliation) - Idea & Initial work

See also the list of [contributors](https://github.com/Noahffiliation/hobby-stats/contributors) who participated in this project.
