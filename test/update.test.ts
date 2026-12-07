// Frissítés a programon belül: csak jóváhagyott, újabb kiadás; ujjlenyomat-ellenőrzés; telepítő-parancs.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  APPROVAL_ASSET,
  compareVersions,
  createUpdater,
  findApprovedUpdate,
  installerCommand,
  installerNameFor,
  installTarget,
  type Release
} from "../src/update.ts";
import { tempDir } from "./helpers.ts";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

function release(version: string, options: { approved?: boolean; prerelease?: boolean; digest?: string } = {}): Release {
  const assets = [
    { name: `Tarhely-figyelo-Windows-${version}.exe`, browser_download_url: `https://x/${version}.exe`, size: 10, digest: `sha256:${options.digest ?? sha(version)}` },
    { name: `Tarhely-figyelo-Mac-AppleSilicon-${version}.dmg`, browser_download_url: `https://x/${version}-arm.dmg`, size: 10, digest: `sha256:${sha(version)}` },
    { name: `Tarhely-figyelo-Mac-Intel-${version}.dmg`, browser_download_url: `https://x/${version}-x64.dmg`, size: 10, digest: `sha256:${sha(version)}` }
  ];
  if (options.approved !== false) {
    assets.push({ name: APPROVAL_ASSET, browser_download_url: `https://x/${version}/jovahagyas.json`, size: 1, digest: "" });
  }
  return {
    tag_name: `v${version}`,
    draft: false,
    prerelease: options.prerelease ?? false,
    body: `### Javítások\n- valami\n\n---\n\n**Letöltés:** …`,
    html_url: `https://github.com/r/releases/tag/v${version}`,
    published_at: "2026-12-07T10:00:00Z",
    assets
  };
}

function fakeFetch(releases: Release[]) {
  return async (url: string): Promise<unknown> => {
    if (url.includes("/releases?")) {
      return releases;
    }
    const match = /\/(\d+\.\d+\.\d+)\/jovahagyas\.json$/.exec(url);
    if (match) {
      return { verzio: match[1], jovahagyta: "Egervári Attila", idopont: "2026-12-07T11:00:00Z" };
    }
    throw new Error(`váratlan cím: ${url}`);
  };
}

describe("frissítés", () => {
  it("verziók összehasonlítása", () => {
    assert.ok(compareVersions("0.10.0", "0.9.3") > 0);
    assert.ok(compareVersions("v0.5.1", "0.5.0") > 0);
    assert.equal(compareVersions("v0.5.0", "0.5.0"), 0);
    assert.ok(compareVersions("0.4.9", "0.5.0") < 0);
  });

  it("a gépnek megfelelő telepítő", () => {
    assert.equal(installerNameFor("win32", "x64", "0.6.0"), "Tarhely-figyelo-Windows-0.6.0.exe");
    assert.equal(installerNameFor("darwin", "arm64", "0.6.0"), "Tarhely-figyelo-Mac-AppleSilicon-0.6.0.dmg");
    assert.equal(installerNameFor("darwin", "x64", "0.6.0"), "Tarhely-figyelo-Mac-Intel-0.6.0.dmg");
    assert.equal(installerNameFor("linux", "x64", "0.6.0"), null);
  });

  it("csak a jóváhagyott, nem pre-release, újabb kiadást ajánlja fel", async () => {
    const releases = [
      release("0.7.0", { approved: false }),
      release("0.6.1", { prerelease: true }),
      release("0.6.0"),
      release("0.5.1"),
      release("0.5.0")
    ];
    const offer = await findApprovedUpdate("0.5.0", fakeFetch(releases), "win32", "x64");
    assert.ok(offer);
    assert.equal(offer.verzio, "0.6.0");
    assert.equal(offer.jovahagyta, "Egervári Attila");
    assert.equal(offer.telepito.nev, "Tarhely-figyelo-Windows-0.6.0.exe");
    assert.equal(offer.telepito.sha256, sha("0.6.0"));
    assert.equal(offer.jegyzet, "### Javítások\n- valami");
    assert.equal(await findApprovedUpdate("0.6.0", fakeFetch(releases), "win32", "x64"), null);
    assert.equal(await findApprovedUpdate("0.5.0", fakeFetch(releases), "linux", "x64"), null);
  });

  it("a más verzióra szóló jóváhagyás nem érvényes", async () => {
    const r = release("0.6.0");
    const fetchJson = async (url: string) => (url.includes("/releases?") ? [r] : { verzio: "0.5.9", jovahagyta: "X" });
    assert.equal(await findApprovedUpdate("0.5.0", fetchJson, "darwin", "arm64"), null);
  });

  it("csak telepített példányban, Macen írható mappában telepíthető", () => {
    const dir = tempDir("frissites-cel");
    assert.equal(installTarget(dir, "win32").ok, false);
    writeFileSync(join(dir, "telepitett.txt"), "x");
    assert.deepEqual(installTarget(dir, "win32"), { ok: true, appDir: dir });
    assert.equal(installTarget(dir, "darwin").ok, false);
    const resources = join(dir, "Apps", "Tarhely-figyelo.app", "Contents", "Resources");
    mkdirSync(resources, { recursive: true });
    writeFileSync(join(resources, "telepitett.txt"), "x");
    const target = installTarget(resources, "darwin");
    assert.deepEqual(target, { ok: true, appDir: join(dir, "Apps", "Tarhely-figyelo.app") });
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      chmodSync(join(dir, "Apps"), 0o555);
      const blocked = installTarget(resources, "darwin");
      chmodSync(join(dir, "Apps"), 0o755);
      assert.equal(blocked.ok, false);
      assert.match(blocked.ok ? "" : blocked.reason, /rendszergazd/);
    }
  });

  it("Windows-telepítő: csendes, ütemezést nem módosít, a felületet újranyitja", () => {
    const { command, args } = installerCommand("win32", "C:\\T\\it's.exe", "C:\\App", 1234, "C:\\T\\f.log");
    assert.equal(command, "powershell.exe");
    const script = args.at(-1) ?? "";
    assert.match(script, /Wait-Process -Id 1234/);
    assert.match(script, /'C:\\T\\it''s\.exe'/);
    assert.match(script, /'\/VERYSILENT'/);
    assert.match(script, /'\/MERGETASKS=!utemezes'/);
    assert.match(script, /felulet\.vbs/);
  });

  it("Mac: az alkalmazás cseréje, hiba esetén a régi marad", { skip: process.platform === "win32" }, () => {
    const dir = tempDir("frissites-mac");
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const mountSource = join(dir, "dmg-tartalom");
    mkdirSync(join(mountSource, "Tarhely-figyelo.app"), { recursive: true });
    writeFileSync(join(mountSource, "Tarhely-figyelo.app", "uj.txt"), "új");
    // hdiutil/ditto/open/xattr helyett egyszerű pótlások
    writeFileSync(join(bin, "hdiutil"), `#!/bin/sh\nif [ "$1" = attach ]; then rmdir "$6"; ln -s "${mountSource}" "$6"; fi\nif [ "$1" = detach ]; then rm -f "$2"; fi\nexit 0\n`);
    writeFileSync(join(bin, "ditto"), `#!/bin/sh\ncp -R "$1" "$2"\n`);
    writeFileSync(join(bin, "open"), `#!/bin/sh\necho "$1" > "${join(dir, "megnyitva")}"\n`);
    writeFileSync(join(bin, "xattr"), "#!/bin/sh\nexit 0\n");
    for (const name of ["hdiutil", "ditto", "open", "xattr"]) chmodSync(join(bin, name), 0o755);
    const app = join(dir, "Tarhely-figyelo.app");
    mkdirSync(app);
    writeFileSync(join(app, "regi.txt"), "régi");
    const { command, args } = installerCommand("darwin", join(dir, "x.dmg"), app, 999_999_999, join(dir, "f.log"));
    const result = spawnSync(command, args, { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(existsSync(join(app, "uj.txt")));
    assert.ok(!existsSync(join(app, "regi.txt")));
    assert.ok(!existsSync(`${app}.regi`));
    assert.equal(readFileSync(join(dir, "megnyitva"), "utf8").trim(), app);
    assert.match(readFileSync(join(dir, "f.log"), "utf8"), /kész/);
  });

  it("letöltés, ujjlenyomat-ellenőrzés, majd a segédfolyamat indítása", async () => {
    const dir = tempDir("frissites-folyamat");
    writeFileSync(join(dir, "telepitett.txt"), "x");
    const spawned: string[][] = [];
    let ready = 0;
    const make = (content: string) =>
      createUpdater({
        current: "0.5.0",
        projectDir: dir,
        workDir: join(dir, "munka"),
        platform: "win32",
        arch: "x64",
        fetchJson: fakeFetch([release("0.6.0")]),
        download: async (_url, destination, onProgress) => {
          writeFileSync(destination, content);
          onProgress(content.length);
          return sha(content);
        },
        spawnDetached: (command, args) => spawned.push([command, ...args]),
        now: () => new Date("2026-12-07T12:00:00Z"),
        pid: 42
      });

    const bad = make("hamisított");
    assert.equal((await bad.view()).ajanlat?.verzio, "0.6.0");
    bad.install(() => (ready += 1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const failed = await bad.view();
    assert.equal(failed.allapot, "hiba");
    assert.match(failed.hiba ?? "", /ujjlenyomat/);
    assert.equal(spawned.length, 0);
    assert.equal(ready, 0);

    const good = make("0.6.0");
    await good.view();
    assert.equal(good.install(() => (ready += 1)).allapot, "letoltes");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal((await good.view()).allapot, "telepites");
    assert.equal(ready, 1);
    assert.equal(spawned.length, 1);
    assert.ok(existsSync(join(dir, "munka", "Tarhely-figyelo-Windows-0.6.0.exe")));
    assert.match(spawned[0]?.at(-1) ?? "", /Tarhely-figyelo-Windows-0\.6\.0\.exe/);
  });

  it("nincs ajánlat: a telepítés nem indul", async () => {
    const dir = tempDir("frissites-nincs");
    writeFileSync(join(dir, "telepitett.txt"), "x");
    const updater = createUpdater({
      current: "0.6.0",
      projectDir: dir,
      workDir: join(dir, "munka"),
      platform: "win32",
      arch: "x64",
      fetchJson: fakeFetch([release("0.6.0")]),
      download: async () => "",
      spawnDetached: () => assert.fail("nem indulhat"),
      now: () => new Date(),
      pid: 1
    });
    assert.equal((await updater.view()).ajanlat, null);
    assert.throws(() => updater.install(() => {}), /Nincs jóváhagyott/);
  });
});
