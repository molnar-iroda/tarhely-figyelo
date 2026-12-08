// A futtatáshoz szükséges függőségek ujjlenyomata (ugyanaz, mint a src/update.ts dependencyKey-e):
// ha két verzióé egyezik, a programon belüli kódcserés frissítés elég; ha nem, teljes telepítés kell.
// Használat: node telepito/fuggosegek.mjs [package.json]
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(process.argv[2] ?? "package.json", "utf8"));
const entries = Object.entries(pkg.dependencies ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
process.stdout.write(createHash("sha256").update(JSON.stringify(entries)).digest("hex").slice(0, 16));
