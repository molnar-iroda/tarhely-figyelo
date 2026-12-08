// Frissítés a programon belül (telepítő nélkül): csak jóváhagyott, újabb kiadás; azonos
// függőségek; ujjlenyomat-ellenőrzés; az indító a frissített kódot futtatja.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { zipSync } from "fflate";

import {
  activeOverride,
  APPROVAL_ASSET,
  codePackageName,
  compareVersions,
  createUpdater,
  defaultSelfTest,
  dependencyKey,
  findApprovedUpdate,
  installCodePackage,
  type Release
} from "../src/update.ts";
import { tempDir } from "./helpers.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PKG = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string; dependencies: Record<string, string> };
const KEY = dependencyKey(PKG);
const sha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

function release(version: string, options: { approved?: boolean; prerelease?: boolean; digest?: string } = {}): Release {
  const assets = [
    { name: `Tarhely-figyelo-Windows-${version}.exe`, browser_download_url: `https://x/${version}.exe`, size: 10, digest: "sha256:00" },
    { name: codePackageName(version), browser_download_url: `https://x/${version}/program.zip`, size: 10, digest: `sha256:${options.digest ?? sha(version)}` }
  ];
  if (options.approved !== false) {
    assets.push({ name: APPROVAL_ASSET, browser_download_url: `https://x/${version}/jovahagyas.json`, size: 1, digest: "" });
  }
  return {
    tag_name: `v${version}`,
    draft: false,
    prerelease: options.prerelease ?? false,
    body: "### Javítások\n- valami\n\n---\n\n**Letöltés:** …",
    html_url: `https://github.com/r/releases/tag/v${version}`,
    assets
  };
}

function fakeFetch(releases: Release[], key = KEY, kodcsere = true) {
  return async (url: string): Promise<unknown> => {
    if (url.includes("/releases?")) {
      return releases;
    }
    const match = /\/(\d+\.\d+\.\d+)\/jovahagyas\.json$/.exec(url);
    if (match) {
      return { verzio: match[1], jovahagyta: "Egervári Attila", idopont: "2026-12-07T11:00:00Z", fuggosegek: key, kodcsere };
    }
    throw new Error(`váratlan cím: ${url}`);
  };
}

/** Kódcsomag a repó src mappájából, a megadott verziószámmal. */
function codePackage(version: string, dependencies: Record<string, string> = PKG.dependencies, extra: Record<string, Uint8Array> = {}): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else files[relative(ROOT, path).replaceAll("\\", "/")] = readFileSync(path);
    }
  };
  walk(join(ROOT, "src"));
  files["package.json"] = Buffer.from(JSON.stringify({ ...PKG, version, dependencies }));
  files["beallitasok.minta.json"] = readFileSync(join(ROOT, "beallitasok.minta.json"));
  return zipSync({ ...files, ...extra });
}

/** Telepített példányt utánzó mappa: package.json, telepitett.txt, node_modules. */
function fakeBase(): string {
  const dir = tempDir("frissites-alap");
  writeFileSync(join(dir, "package.json"), JSON.stringify(PKG));
  writeFileSync(join(dir, "telepitett.txt"), "x");
  mkdirSync(join(dir, "node_modules"));
  return dir;
}

describe("frissítés (kódcsere)", () => {
  it("verziók összehasonlítása", () => {
    assert.ok(compareVersions("0.10.0", "0.9.3") > 0);
    assert.ok(compareVersions("v0.5.1", "0.5.0") > 0);
    assert.equal(compareVersions("v0.5.0", "0.5.0"), 0);
    assert.ok(compareVersions("0.4.9", "0.5.0") < 0);
  });

  it("a függőség-kulcs ugyanaz, mint amit a kiadás-folyamat számol", () => {
    const result = spawnSync(process.execPath, [join(ROOT, "telepito", "fuggosegek.mjs"), join(ROOT, "package.json")], { encoding: "utf8" });
    assert.equal(result.stdout, KEY);
    assert.notEqual(dependencyKey({ dependencies: { ...PKG.dependencies, uj: "1.0.0" } }), KEY);
    assert.equal(dependencyKey({ dependencies: Object.fromEntries(Object.entries(PKG.dependencies).reverse()) }), KEY);
  });

  it("csak a jóváhagyott, nem pre-release, újabb kiadást ajánlja fel", async () => {
    const releases = [release("0.7.0", { approved: false }), release("0.6.1", { prerelease: true }), release("0.6.0"), release("0.5.0")];
    const offer = await findApprovedUpdate("0.5.0", fakeFetch(releases));
    assert.ok(offer);
    assert.equal(offer.verzio, "0.6.0");
    assert.equal(offer.jovahagyta, "Egervári Attila");
    assert.equal(offer.csomag.nev, "Tarhely-figyelo-program-0.6.0.zip");
    assert.equal(offer.csomag.sha256, sha("0.6.0"));
    assert.equal(offer.jegyzet, "### Javítások\n- valami");
    assert.equal(await findApprovedUpdate("0.6.0", fakeFetch(releases)), null);
  });

  it("a más verzióra szóló jóváhagyás nem érvényes", async () => {
    const fetchJson = async (url: string) => (url.includes("/releases?") ? [release("0.6.0")] : { verzio: "0.5.9", jovahagyta: "X", fuggosegek: KEY });
    assert.equal(await findApprovedUpdate("0.5.0", fetchJson), null);
  });

  it("kicsomagolás, élesítés; a régi verziók takarítása", async () => {
    const base = fakeBase();
    const programDir = join(tempDir("frissites-program"), "program");
    for (const version of ["9.0.0", "9.0.1", "9.0.2"]) {
      await installCodePackage(codePackage(version), programDir, version, base);
    }
    assert.deepEqual(readdirSync(programDir).sort(), ["9.0.1", "9.0.2", "aktiv.json"]);
    assert.equal(activeOverride(base, programDir), join(programDir, "9.0.2"));
    assert.ok(existsSync(join(programDir, "9.0.2", "src", "cli.ts")));
    assert.ok(existsSync(join(programDir, "9.0.2", "node_modules")));
  });

  it("nem élesít: más verzió, más függőségek, hiányos csomag, kilépő fájlnév", async () => {
    const base = fakeBase();
    const programDir = join(tempDir("frissites-rossz"), "program");
    await assert.rejects(installCodePackage(codePackage("9.0.0"), programDir, "9.0.1", base), /nem egyezik/);
    await assert.rejects(installCodePackage(codePackage("9.0.0", { ...PKG.dependencies, uj: "1.0.0" }), programDir, "9.0.0", base), /teljes telepítéssel/);
    await assert.rejects(installCodePackage(zipSync({ "package.json": Buffer.from("{}") }), programDir, "9.0.0", base), /hiányos/);
    await assert.rejects(installCodePackage(codePackage("9.0.0", PKG.dependencies, { "../kint.txt": Buffer.from("x") }), programDir, "9.0.0", base), /Érvénytelen fájlnév/);
    assert.equal(activeOverride(base, programDir), null);
  });

  it("a telepítettnél nem újabb kódot nem futtatja", async () => {
    const base = fakeBase();
    const programDir = join(tempDir("frissites-regi"), "program");
    await installCodePackage(codePackage("9.0.0"), programDir, "9.0.0", base);
    writeFileSync(join(base, "package.json"), JSON.stringify({ ...PKG, version: "9.1.0" }));
    assert.equal(activeOverride(base, programDir), null);
  });

  it("az indító a frissített kódot futtatja", async () => {
    const data = tempDir("frissites-indito");
    const programDir = join(data, "program");
    await installCodePackage(codePackage("98.0.0"), programDir, "98.0.0", ROOT);
    const env = { ...process.env, TARHELY_BEALLITASOK: join(data, "beallitasok.json") };
    const updated = spawnSync(process.execPath, [join(ROOT, "src", "indito.ts"), "--verzio"], { encoding: "utf8", env });
    assert.equal(updated.stdout, "98.0.0\n", updated.stderr);
    const plain = spawnSync(process.execPath, [join(ROOT, "src", "indito.ts"), "--verzio"], { encoding: "utf8", env: { ...process.env, TARHELY_BEALLITASOK: join(tempDir("ures"), "b.json") } });
    assert.equal(plain.stdout, `${PKG.version}\n`);
  });

  it("frissítés: letöltés, ujjlenyomat, élesítés, újraindítás", async () => {
    const base = fakeBase();
    const programDir = join(tempDir("frissites-folyamat"), "program");
    const good = codePackage("90.0.0");
    let ready = 0;
    const make = (bytes: Uint8Array, key = KEY) =>
      createUpdater({
        current: "89.0.0",
        baseDir: base,
        programDir,
        fetchJson: fakeFetch([release("90.0.0", { digest: sha(good) })], key),
        fetchBytes: async () => bytes,
        selfTest: async () => "90.0.0",
        now: () => new Date("2026-12-07T12:00:00Z")
      });

    const tampered = make(codePackage("90.0.0", PKG.dependencies, { "src/hamis.ts": Buffer.from("x") }));
    assert.equal((await tampered.view()).telepitheto, true);
    tampered.install(() => (ready += 1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const failed = await tampered.view();
    assert.equal(failed.allapot, "hiba");
    assert.match(failed.hiba ?? "", /ujjlenyomat/);
    assert.equal(ready, 0);

    const other = make(good, "masfuggoseg");
    const blocked = await other.view();
    assert.equal(blocked.telepitheto, false);
    assert.match(blocked.akadaly ?? "", /rendszergazd/);
    assert.throws(() => other.install(() => {}), /rendszergazd/);

    const updater = make(good);
    await updater.view();
    assert.equal(updater.install(() => (ready += 1)).allapot, "telepites");
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal((await updater.view()).allapot, "kesz");
    assert.equal(ready, 1);
    assert.equal(activeOverride(base, programDir), join(programDir, "90.0.0"));
  });

  it("nincs ajánlat vagy fejlesztői példány: nem frissít", async () => {
    const base = fakeBase();
    const deps = {
      current: "0.6.0",
      baseDir: base,
      programDir: join(base, "p"),
      fetchJson: fakeFetch([release("0.6.0")]),
      fetchBytes: async () => assert.fail("nem tölthet le"),
      selfTest: async () => assert.fail("nem indíthat"),
      now: () => new Date()
    };
    const updater = createUpdater(deps);
    assert.equal((await updater.view()).ajanlat, null);
    assert.throws(() => updater.install(() => {}), /Nincs jóváhagyott/);
    const dev = createUpdater({ ...deps, current: "0.5.0", baseDir: ROOT });
    const view = await dev.view();
    assert.equal(view.telepitheto, false);
    assert.match(view.akadaly ?? "", /fejlesztői/);
  });

  it("ha az új verzió nem indul el a gépen: visszaállás, és többet nem próbálkozik", async () => {
    const base = fakeBase();
    const programDir = join(tempDir("frissites-tiltott"), "program");
    await installCodePackage(codePackage("0.5.5"), programDir, "0.5.5", base);
    const previous = readFileSync(join(programDir, "aktiv.json"), "utf8");
    const good = codePackage("0.6.0");
    let ready = 0;
    const updater = createUpdater({
      current: "0.5.5",
      baseDir: base,
      programDir,
      fetchJson: fakeFetch([release("0.6.0", { digest: sha(good) })]),
      fetchBytes: async () => good,
      selfTest: async () => "Hozzáférés megtagadva",
      now: () => new Date("2026-12-07T12:00:00Z")
    });
    await updater.view();
    updater.install(() => (ready += 1));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const view = await updater.view();
    assert.equal(view.allapot, "hiba");
    assert.match(view.hiba ?? "", /nem indult el/);
    assert.equal(ready, 0);
    assert.equal(readFileSync(join(programDir, "aktiv.json"), "utf8"), previous);
    assert.ok(!existsSync(join(programDir, "0.6.0")));
    const again = createUpdater({
      current: "0.5.5",
      baseDir: base,
      programDir,
      fetchJson: fakeFetch([release("0.6.0", { digest: sha(good) })]),
      fetchBytes: async () => good,
      selfTest: async () => "0.6.0",
      now: () => new Date()
    });
    const blocked = await again.view();
    assert.equal(blocked.telepitheto, false);
    assert.match(blocked.akadaly ?? "", /nem működik/);
  });

  it("központi kapcsoló: ha a kódcsere ki van kapcsolva, csak jelzi az új verziót", async () => {
    const base = fakeBase();
    const updater = createUpdater({
      current: "0.5.0",
      baseDir: base,
      programDir: join(base, "p"),
      fetchJson: fakeFetch([release("0.6.0")], KEY, false),
      fetchBytes: async () => assert.fail("nem tölthet le"),
      selfTest: async () => assert.fail("nem indíthat"),
      now: () => new Date()
    });
    const view = await updater.view();
    assert.equal(view.ajanlat?.verzio, "0.6.0");
    assert.equal(view.telepitheto, false);
    assert.match(view.akadaly ?? "", /központilag/);
  });

  it("a valódi próbaindítás a frissített verziót jelenti", async () => {
    const data = tempDir("frissites-proba");
    const programDir = join(data, "program");
    await installCodePackage(codePackage("97.0.0"), programDir, "97.0.0", ROOT);
    assert.equal(await defaultSelfTest(ROOT, programDir), "97.0.0");
  });
});
