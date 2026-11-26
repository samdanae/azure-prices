# azure-prices

A daily snapshot of Azure retail list prices from the [Retail Prices API](https://learn.microsoft.com/en-us/rest/api/cost-management/retail-prices/azure-retail-prices), and a record of what changed since the last one.

It tracks pay-as-you-go prices in USD for VMs, App Service, SQL, Storage, Cosmos DB and a few more services in four regions. Spot and low priority prices are left out.

## Run it yourself

You need Node 22 or newer. There's nothing to install.

```bash
git clone git@github.com:samdanae/azure-prices.git
cd azure-prices
node scripts/update.mjs
```

A full run takes about four minutes. The script is throttled to stay friendly with the API.

## What you get

- `data/latest.json` is the last snapshot, one meter per line. Git history is the price history.
- `data/changes/<date>.json` lists what went up, what went down, what's new and what was retired that day. It's only written when something changed.
- `data/summary.json` is a small roll-up with the biggest moves and the number of meters tracked.

Set `PRICES_DATA_DIR` to write somewhere else.

To change which services and regions are tracked, edit the lists at the top of `scripts/update.mjs`.

## Run it daily

`.github/workflows/update.yml` runs the script every day at 06:17 UTC and commits the data when it changed. Fork the repo and the same workflow works on your fork.

The script refuses to save a run if a service and region that had prices comes back empty, because that's far more likely an API hiccup than every price being retired.
