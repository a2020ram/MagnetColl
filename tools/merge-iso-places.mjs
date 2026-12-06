import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const placesPath = path.join(root, "data", "places.json");
const coatsPath = path.join(root, "data", "iso-wiki-coats.json");
const mledozePath = "C:/CoA-site/data/sources/admin/cache/mledoze-countries.json";

const contMap = {
  Africa: "Африка",
  Asia: "Азия",
  Europe: "Европа",
  "North America": "Северная Америка",
  "South America": "Южная Америка",
  Oceania: "Океания",
  Antarctica: "Антарктика",
  Americas: "Северная Америка",
};
const orderMap = {
  Европа: 0,
  Азия: 1,
  Африка: 2,
  "Северная Америка": 3,
  "Южная Америка": 4,
  Океания: 5,
  Антарктика: 6,
};
const folderMap = {
  Европа: "europe",
  Азия: "asia",
  Африка: "africa",
  "Северная Америка": "north-america",
  "Южная Америка": "south-america",
  Океания: "oceania",
  Антарктика: "antarctica",
};

function wikiCoat(file) {
  const encoded = file.split("/").map(encodeURIComponent).join("/");
  return `https://commons.wikimedia.org/wiki/Special:FilePath/${encoded}?width=480`;
}

function ruName(c) {
  const t = c.translations || {};
  return (t.rus && t.rus.common) || (t.rus && t.rus.official) || c.name.common;
}

function continentFor(c) {
  if (c.region === "Antarctic") return "Антарктика";
  if (c.region === "Americas") {
    if (c.subregion === "South America") return "Южная Америка";
    return "Северная Америка";
  }
  return contMap[c.region] || c.region;
}

const existing = JSON.parse(fs.readFileSync(placesPath, "utf8"));
const coats = JSON.parse(fs.readFileSync(coatsPath, "utf8"));
const mledoze = JSON.parse(fs.readFileSync(mledozePath, "utf8"));
const byCode = new Map(existing.map((p) => [p.countryCode, p]));
const missingIso = mledoze.filter((c) => c.cca2 && !byCode.has(c.cca2));

const additions = [];
for (const c of missingIso) {
  const code = c.cca2;
  const continent = continentFor(c);
  const folder = folderMap[continent] || "other";
  const slug = code.toLowerCase();
  const wikiFile = coats[code];
  if (!wikiFile) {
    throw new Error(`No wiki coat for ${code}`);
  }
  additions.push({
    id: `country:${slug}`,
    name: ruName(c),
    nameEn: c.name.common,
    continent,
    continentOrder: orderMap[continent] ?? 50,
    countryCode: code,
    coaPath: `/media/coats/${folder}/${slug}/coat.png`,
    coaWiki: wikiCoat(wikiFile),
    lat: c.latlng[0],
    lng: c.latlng[1],
  });
}

if (!byCode.has("AB")) {
  additions.push({
    id: "country:ab",
    name: "Абхазия",
    nameEn: "Abkhazia",
    continent: "Азия",
    continentOrder: 1,
    countryCode: "AB",
    coaPath: "/media/coats/asia/ab/coat.png",
    coaWiki: wikiCoat(coats.AB),
    lat: 43.001,
    lng: 41.023,
  });
}

const merged = existing.concat(additions);
merged.sort((a, b) => a.name.localeCompare(b.name, "ru", { sensitivity: "base" }));

for (const old of existing) {
  const next = merged.find((p) => p.countryCode === old.countryCode);
  if (JSON.stringify(old) !== JSON.stringify(next)) {
    throw new Error(`Existing entry changed: ${old.countryCode}`);
  }
}

const outbox = path.join(root, ".tg_outbox");
fs.mkdirSync(outbox, { recursive: true });
fs.writeFileSync(path.join(outbox, "places-before-iso-merge.json"), JSON.stringify(existing, null, 2) + "\n");
fs.writeFileSync(placesPath, JSON.stringify(merged, null, 2) + "\n");

console.log(
  JSON.stringify({
    was: existing.length,
    added: additions.length,
    now: merged.length,
    codes: additions.map((a) => a.countryCode).sort().join(", "),
  })
);