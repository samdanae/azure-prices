// Snapshots Azure retail list prices, records what changed since the last snapshot, and writes a small summary.
// Usage: node scripts/update.mjs
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SERVICES = [
	'Virtual Machines',
	'Azure App Service',
	'SQL Database',
	'Storage',
	'Functions',
	'Azure Container Apps',
	'Azure Kubernetes Service',
	'Azure Cosmos DB',
];
const REGIONS = ['eastus', 'westeurope', 'australiaeast', 'newzealandnorth'];
const API = 'https://prices.azure.com/api/retail/prices';
const DATA_DIR = process.env.PRICES_DATA_DIR ?? join(import.meta.dirname, '../data');
const CHANGES_DIR = join(DATA_DIR, 'changes');
const LATEST_FILE = join(DATA_DIR, 'latest.json');
const SUMMARY_FILE = join(DATA_DIR, 'summary.json');
const RECENT_DAYS = 60;
const MAX_LIST = 400;
const PER_SERVICE = 60;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url) {
	for (let attempt = 1; ; attempt++) {
		try {
			const res = await fetch(url);
			if (res.ok) return await res.json();
			if (attempt >= 6 || (res.status < 500 && res.status !== 429)) throw new Error(`${res.status} ${res.statusText} for ${url}`);
		} catch (error) {
			if (attempt >= 6) throw error;
		}
		await sleep(1000 * 2 ** attempt);
	}
}

const isSpotOrLowPriority = (i) => /spot|low priority/i.test(`${i.skuName} ${i.meterName}`);

async function fetchPrices(service, region) {
	const filter = `serviceName eq '${service}' and armRegionName eq '${region}' and priceType eq 'Consumption'`;
	let url = `${API}?currencyCode='USD'&$filter=${encodeURIComponent(filter)}`;
	const items = [];
	while (url) {
		const page = await getJson(url);
		items.push(...page.Items);
		url = page.NextPageLink;
		await sleep(200);
	}
	return items.filter((i) => !isSpotOrLowPriority(i));
}

const toRecord = (i) => ({
	k: `${i.armRegionName}|${i.meterId}|${i.skuId}|${i.tierMinimumUnits}`,
	service: i.serviceName,
	region: i.armRegionName,
	product: i.productName,
	sku: i.skuName,
	meter: i.meterName,
	unit: i.unitOfMeasure,
	price: i.retailPrice,
	effective: i.effectiveStartDate.slice(0, 10),
});

// One record per line keeps the daily git diff readable.
const writeLines = (file, records) => writeFileSync(file, `[\n${records.map((r) => JSON.stringify(r)).join(',\n')}\n]\n`);
const readJson = (file, fallback) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback);
const samePrice = (a, b) => Math.abs(a - b) < 1e-9;

async function main() {
	const today = new Date().toISOString().slice(0, 10);
	const byKey = new Map();
	const counts = {};
	for (const service of SERVICES) {
		for (const region of REGIONS) {
			const items = await fetchPrices(service, region);
			for (const item of items) byKey.set(toRecord(item).k, toRecord(item));
			counts[`${service}|${region}`] = items.length;
			console.log(`${service} / ${region}: ${items.length}`);
		}
	}

	const previous = readJson(LATEST_FILE, []);
	const previousByKey = new Map(previous.map((r) => [r.k, r]));
	const previousCounts = {};
	for (const r of previous) previousCounts[`${r.service}|${r.region}`] = (previousCounts[`${r.service}|${r.region}`] ?? 0) + 1;
	// An empty answer for something that had prices is far more likely an API hiccup than every price being retired.
	const emptied = Object.keys(previousCounts).filter((k) => !counts[k]);
	if (emptied.length) throw new Error(`No prices came back for ${emptied.join(', ')}. Not saving this run.`);

	const current = [...byKey.values()].sort((a, b) => a.k.localeCompare(b.k));
	if (previous.length) {
		const up = [];
		const down = [];
		const added = [];
		for (const r of current) {
			const old = previousByKey.get(r.k);
			if (!old) added.push(r);
			else if (!samePrice(old.price, r.price)) (r.price > old.price ? up : down).push({ ...r, was: old.price });
		}
		const retired = previous.filter((r) => !byKey.has(r.k));
		if (up.length + down.length + added.length + retired.length) {
			mkdirSync(CHANGES_DIR, { recursive: true });
			writeFileSync(join(CHANGES_DIR, `${today}.json`), `${JSON.stringify({ date: today, up, down, added, retired }, null, '\t')}\n`);
		}
		console.log(`up ${up.length}, down ${down.length}, new ${added.length}, retired ${retired.length}`);
	}
	writeLines(LATEST_FILE, current);
	writeSummary(current, today);
}

function writeSummary(current, today) {
	const changeFiles = existsSync(CHANGES_DIR)
		? readdirSync(CHANGES_DIR)
				.filter((f) => f.endsWith('.json'))
				.sort()
		: [];
	const days = changeFiles.map((f) => readJson(join(CHANGES_DIR, f)));
	const pct = (c) => (c.was ? (c.price - c.was) / c.was : 0);
	const moves = days
		.flatMap((d) => [...d.up, ...d.down].map((c) => ({ ...c, date: d.date, change: pct(c) })))
		.filter((c) => c.was > 0)
		.sort((a, b) => b.date.localeCompare(a.date) || Math.abs(b.change) - Math.abs(a.change))
		.slice(0, MAX_LIST);
	const cutoff = new Date(Date.parse(today) - RECENT_DAYS * 86400000).toISOString().slice(0, 10);
	const effectiveRecently = current
		.filter((r) => r.effective >= cutoff && r.effective <= today && r.price > 0)
		.sort((a, b) => b.effective.localeCompare(a.effective) || a.k.localeCompare(b.k));
	const recentlyEffective = SERVICES.flatMap((name) => effectiveRecently.filter((r) => r.service === name).slice(0, PER_SERVICE));
	const effectiveByDay = {};
	for (const r of effectiveRecently) effectiveByDay[r.effective] = (effectiveByDay[r.effective] ?? 0) + 1;
	const strip = ({ k, ...rest }) => rest;
	const previousSummary = readJson(SUMMARY_FILE, {});
	const summary = {
		updated: today,
		trackingSince: previousSummary.trackingSince ?? today,
		currency: 'USD',
		regions: REGIONS,
		services: SERVICES.map((name) => ({
			name,
			meters: current.filter((r) => r.service === name).length,
		})),
		meters: current.length,
		days: days.map((d) => ({
			date: d.date,
			up: d.up.length,
			down: d.down.length,
			added: d.added.length,
			retired: d.retired.length,
		})),
		moves: moves.map(strip),
		effectiveByDay: Object.entries(effectiveByDay).map(([date, count]) => ({
			date,
			count,
		})),
		recentlyEffective: recentlyEffective.map(strip),
	};
	writeFileSync(SUMMARY_FILE, `${JSON.stringify(summary, null, '\t')}\n`);
}

await main();
