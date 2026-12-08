// Belépési pont a telepített indítóknak (tarhely.cmd, tarhely.sh): ha a programon belüli
// frissítés újabb, jóváhagyott kódot tett a felhasználó adatmappájába, azt futtatja,
// különben a telepített kódot. Ha a frissített kód el sem indul, a telepítettre áll vissza.

import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { activeOverride, programDirOf } from "./update.ts";

const baseDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const configPath = process.env.TARHELY_BEALLITASOK;
const override = configPath ? activeOverride(baseDir, programDirOf(configPath)) : null;

process.env.TARHELY_ALAP = baseDir;
if (override !== null) {
  try {
    await import(pathToFileURL(join(override, "src", "cli.ts")).href);
  } catch (error) {
    process.stderr.write(`A frissített program nem indult el (${String(error)}); a telepített verzió fut.\n`);
    await import("./cli.ts");
  }
} else {
  await import("./cli.ts");
}
