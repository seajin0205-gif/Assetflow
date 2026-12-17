# Assetflow

A portfolio dashboard that puts holdings, risk, and the next trade on one screen.

<img src="docs/dashboard.png" alt="Assetflow dashboard, with net worth, a risk score, and SVG charts" width="1200">

## Features

- React and TypeScript UI/UX implementation of the portfolio dashboard and order ticket
- Interactive interfaces for the risk score, filters, mood tracker, and buy or sell orders
- SVG/Charts, drawn with Recharts, for revenue growth, exposure, and risk factors
- Responsive design for the desktop dashboard and the phone trade screen
- Visual-to-code of the designed dashboard, carried into the live interface

## Run locally

```bash
npm install
npm run dev
```

Open http://localhost:8080. Node.js 22 or newer.

| Path | Page |
| --- | --- |
| `/` | Dashboard |
| `/trade`, `/en/trade` | Order ticket |
| `/portfolio`, `/en/portfolio` | Case study |
