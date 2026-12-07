// Frissítés a programon belül, telepítő nélkül. Csak olyan kiadást ajánlunk fel,
// amelyet a rendszergazda (Attila) jóváhagyott: a jóváhagyás után a kiadás-folyamat
// egy „jovahagyas.json” fájlt tesz a kiadáshoz, és a program csak az ilyen kiadást látja.
//
// A frissítés nem futtat telepítőt, és nem ír a program mappájába (ahhoz rendszergazdai
// jog kellhet). A kiadás „kódcsomagját” (a program szkriptjei, néhány száz KB) a
// felhasználó adatmappájába bontjuk ki (…/Tarhely-figyelo/program/<verzió>), és az
// indító (src/indito.ts) a következő indítástól ezt futtatja a telepített Node-dal,
// böngészővel és függőségekkel. Ha egy új verzió más függőségeket kér (pl. új Node-os
// összetevőt), a kódcsere nem elég: azt a rendszergazdának kell telepítenie.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

import { describeError } from "./errors.ts";

export const REPO = "molnar-iroda/tarhely-figyelo";
export const APPROVAL_ASSET = "jovahagyas.json";
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const MAX_PACKAGE_BYTES = 50 * 1024 * 1024;

export const codePackageName = (version: string) => `Tarhely-figyelo-program-${version}.zip`;

export interface ReleaseAsset {
  readonly name: string;
  readonly browser_download_url: string;
  readonly size: number;
  readonly digest?: string | null;
}

export interface Release {
  readonly tag_name: string;
  readonly draft: boolean;
  readonly prerelease: boolean;
  readonly body?: string | null;
  readonly html_url: string;
  readonly assets: readonly ReleaseAsset[];
}

export interface Offer {
  readonly verzio: string;
  readonly jegyzet: string;
  readonly oldal: string;
  readonly jovahagyta: string;
  readonly jovahagyasIdeje: string;
  /** A kiadás függőség-kulcsa: ha eltér a telepítettől, csak teljes telepítéssel frissíthető. */
  readonly fuggosegek: string;
  /** false: a rendszergazda központilag (Intune) telepíti, a programon belüli kódcsere ki van kapcsolva. */
  readonly kodcsere: boolean;
  readonly csomag: { readonly nev: string; readonly url: string; readonly meret: number; readonly sha256: string };
}

/** Számszerű verzió-összehasonlítás („0.10.0” > „0.9.3”); a „v” előtag nem számít. */
export function compareVersions(a: string, b: string): number {
  const parts = (value: string) => value.replace(/^v/, "").split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  const left = parts(a);
  const right = parts(b);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return 0;
}

/**
 * A futtatáshoz szükséges függőségek ujjlenyomata a package.json „dependencies”
 * részéből. Ugyanezt számolja a kiadás-folyamat is (telepito/fuggosegek.mjs).
 */
export function dependencyKey(packageJson: { dependencies?: Record<string, string> }): string {
  const entries = Object.entries(packageJson.dependencies ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash("sha256").update(JSON.stringify(entries)).digest("hex").slice(0, 16);
}

function readPackage(dir: string): { version: string; key: string } | null {
  try {
    const parsed = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version?: unknown; dependencies?: Record<string, string> };
    return typeof parsed.version === "string" ? { version: parsed.version, key: dependencyKey(parsed) } : null;
  } catch {
    return null;
  }
}

/** A telepített program mappája (az indító adja meg, ha frissített kód fut). */
export function installDir(projectDir: string): string {
  return process.env.TARHELY_ALAP ?? projectDir;
}

/** A letöltött kódcsomagok helye: a beállítások mellett, a felhasználó adatmappájában. */
export const programDirOf = (configPath: string) => join(dirname(resolve(configPath)), "program");

/**
 * A futtatandó frissített kód mappája, ha van érvényes: újabb a telepítettnél, ugyanazokkal
 * a függőségekkel, és megvan a belépési pontja. Különben null (a telepített kód fut).
 */
export function activeOverride(baseDir: string, programDir: string): string | null {
  const base = readPackage(baseDir);
  if (base === null) {
    return null;
  }
  try {
    const active = JSON.parse(readFileSync(join(programDir, "aktiv.json"), "utf8")) as { verzio?: unknown };
    if (typeof active.verzio !== "string" || !/^\d+\.\d+\.\d+$/.test(active.verzio)) {
      return null;
    }
    const dir = join(programDir, active.verzio);
    const pkg = readPackage(dir);
    if (pkg === null || pkg.version !== active.verzio || compareVersions(pkg.version, base.version) <= 0 || pkg.key !== base.key) {
      return null;
    }
    return existsSync(join(dir, "src", "cli.ts")) ? dir : null;
  } catch {
    return null;
  }
}

/** Kicsomagolja és élesíti a kódcsomagot; a következő indítástól ez fut. */
export async function installCodePackage(zip: Uint8Array, programDir: string, version: string, baseDir: string): Promise<string> {
  const { unzipSync } = await import("fflate");
  const files = unzipSync(zip);
  const pkgBytes = files["package.json"];
  if (pkgBytes === undefined || files["src/cli.ts"] === undefined) {
    throw new Error("A kódcsomag hiányos.");
  }
  const pkg = JSON.parse(Buffer.from(pkgBytes).toString("utf8")) as { version?: string; dependencies?: Record<string, string> };
  const base = readPackage(baseDir);
  if (pkg.version !== version) {
    throw new Error(`A kódcsomag verziója (${pkg.version ?? "?"}) nem egyezik a kiadáséval (${version}).`);
  }
  if (base === null || dependencyKey(pkg) !== base.key) {
    throw new Error("Ez a verzió új összetevőket igényel, ezért csak teljes telepítéssel frissíthető (rendszergazda).");
  }
  mkdirSync(programDir, { recursive: true });
  const target = join(programDir, version);
  const staging = `${target}.uj`;
  rmSync(staging, { recursive: true, force: true });
  for (const [name, content] of Object.entries(files)) {
    if (name.endsWith("/")) {
      continue;
    }
    const path = resolve(staging, name);
    if (relative(staging, path).startsWith("..") || path === staging || !path.startsWith(staging + sep)) {
      throw new Error(`Érvénytelen fájlnév a kódcsomagban: ${name}`);
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  // A függőségeket a telepített példányéból használjuk (Windowson „junction”: nem kell hozzá jog).
  symlinkSync(join(baseDir, "node_modules"), join(staging, "node_modules"), process.platform === "win32" ? "junction" : "dir");
  rmSync(target, { recursive: true, force: true });
  renameSync(staging, target);
  const active = join(programDir, "aktiv.json");
  writeFileSync(`${active}.uj`, `${JSON.stringify({ verzio: version, telepitve: new Date().toISOString() })}\n`);
  renameSync(`${active}.uj`, active);
  // A régebbi letöltött verziókat töröljük (a mostanit és az eggyel korábbit megtartjuk).
  const versions = readdirSync(programDir)
    .filter((name) => /^\d+\.\d+\.\d+$/.test(name))
    .sort(compareVersions);
  for (const old of versions.slice(0, -2)) {
    rmSync(join(programDir, old), { recursive: true, force: true });
  }
  return target;
}

export type FetchJson = (url: string) => Promise<unknown>;
export type FetchBytes = (url: string) => Promise<Uint8Array>;

/** A legújabb jóváhagyott kiadás, ha újabb a futó verziónál; különben null. */
export async function findApprovedUpdate(current: string, fetchJson: FetchJson): Promise<Offer | null> {
  const releases = (await fetchJson(`https://api.github.com/repos/${REPO}/releases?per_page=20`)) as Release[];
  if (!Array.isArray(releases)) {
    throw new Error("A GitHub válasza nem értelmezhető.");
  }
  const candidates = releases
    .filter((release) => !release.draft && !release.prerelease && compareVersions(release.tag_name, current) > 0)
    .filter((release) => release.assets.some((asset) => asset.name === APPROVAL_ASSET))
    .sort((a, b) => compareVersions(b.tag_name, a.tag_name));
  for (const release of candidates) {
    const version = release.tag_name.replace(/^v/, "");
    const approvalAsset = release.assets.find((asset) => asset.name === APPROVAL_ASSET);
    const pack = release.assets.find((asset) => asset.name === codePackageName(version));
    const sha256 = pack?.digest?.startsWith("sha256:") ? pack.digest.slice("sha256:".length) : null;
    if (approvalAsset === undefined || pack === undefined || sha256 === null) {
      continue;
    }
    const approval = (await fetchJson(approvalAsset.browser_download_url)) as Record<string, unknown> | null;
    if (approval === null || typeof approval !== "object" || approval.verzio !== version || typeof approval.fuggosegek !== "string") {
      continue;
    }
    return {
      verzio: version,
      jegyzet: (release.body ?? "").split(/\n---\n/)[0]?.trim() ?? "",
      oldal: release.html_url,
      jovahagyta: typeof approval.jovahagyta === "string" && approval.jovahagyta !== "" ? approval.jovahagyta : "ismeretlen",
      jovahagyasIdeje: typeof approval.idopont === "string" ? approval.idopont : "",
      fuggosegek: approval.fuggosegek,
      kodcsere: approval.kodcsere !== false,
      csomag: { nev: pack.name, url: pack.browser_download_url, meret: pack.size, sha256 }
    };
  }
  return null;
}

const HEADERS = { accept: "application/vnd.github+json", "user-agent": "tarhely-figyelo" };

export async function defaultFetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) {
    throw new Error(`A frissítések lekérdezése nem sikerült (HTTP ${response.status}).`);
  }
  return response.json();
}

export async function defaultFetchBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url, { headers: { "user-agent": "tarhely-figyelo" }, signal: AbortSignal.timeout(120_000) });
  if (!response.ok) {
    throw new Error(`A kódcsomag letöltése nem sikerült (HTTP ${response.status}).`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > MAX_PACKAGE_BYTES) {
    throw new Error("A kódcsomag gyanúsan nagy, nem telepítem.");
  }
  return bytes;
}

export type UpdatePhase = "nincs" | "telepites" | "kesz" | "hiba";

export interface UpdateView {
  readonly jelenlegi: string;
  readonly ellenorizve: string | null;
  readonly ajanlat: Offer | null;
  readonly telepitheto: boolean;
  readonly akadaly: string | null;
  readonly allapot: UpdatePhase;
  readonly hiba: string | null;
}

/** A frissített kód próbaindítása (`--verzio`): ha a gép nem engedi futni, nem élesítjük. */
export type SelfTest = (baseDir: string, programDir: string) => Promise<string>;

export const defaultSelfTest: SelfTest = (baseDir, programDir) =>
  new Promise((resolveTest) => {
    execFile(
      process.execPath,
      [join(baseDir, "src", "indito.ts"), "--verzio"],
      {
        cwd: baseDir,
        timeout: 60_000,
        windowsHide: true,
        env: { ...process.env, TARHELY_BEALLITASOK: join(dirname(programDir), "beallitasok.json") }
      },
      (_error, stdout) => resolveTest(String(stdout).trim())
    );
  });

const BLOCKED_FILE = "kodcsere-nem-mukodik.json";

export interface UpdaterDeps {
  readonly current: string;
  /** A telepített program mappája (node_modules, telepitett.txt). */
  readonly baseDir: string;
  readonly programDir: string;
  readonly fetchJson: FetchJson;
  readonly fetchBytes: FetchBytes;
  readonly selfTest: SelfTest;
  readonly now: () => Date;
}

export interface Updater {
  view(force?: boolean): Promise<UpdateView>;
  /** Letölti, ellenőrzi és élesíti a kódcsomagot; utána a felületnek újra kell indulnia. */
  install(onReady: () => void): UpdateView;
}

export function createUpdater(deps: UpdaterDeps): Updater {
  let checkedAt: Date | null = null;
  let offer: Offer | null = null;
  let checkError: string | null = null;
  let phase: UpdatePhase = "nincs";
  let failure: string | null = null;

  async function refresh(force: boolean): Promise<void> {
    const now = deps.now();
    if (!force && checkedAt !== null && now.getTime() - checkedAt.getTime() < CHECK_INTERVAL_MS) {
      return;
    }
    checkedAt = now;
    try {
      offer = await findApprovedUpdate(deps.current, deps.fetchJson);
      checkError = null;
    } catch (error) {
      checkError = describeError(error);
    }
  }

  function obstacle(): string | null {
    if (!existsSync(join(deps.baseDir, "telepitett.txt"))) {
      return "Ez nem telepített példány (fejlesztői mappából fut), itt git-tel frissíts.";
    }
    if (offer !== null && !offer.kodcsere) {
      return "Ezt a verziót a rendszergazda központilag telepíti (a programon belüli frissítés ki van kapcsolva); nincs teendőd.";
    }
    if (existsSync(join(deps.programDir, BLOCKED_FILE))) {
      return "Ezen a gépen a programon belüli frissítés nem működik (a rendszer nem engedte elindulni az új verziót), ezért a frissítést a rendszergazda telepíti.";
    }
    const base = readPackage(deps.baseDir);
    if (offer !== null && (base === null || base.key !== offer.fuggosegek)) {
      return "Ez a verzió új összetevőket igényel, ezért a programon belül nem frissíthető: a teljes telepítőt a rendszergazdának kell telepítenie.";
    }
    return null;
  }

  function snapshot(): UpdateView {
    const reason = obstacle();
    return {
      jelenlegi: deps.current,
      ellenorizve: checkedAt?.toISOString() ?? null,
      ajanlat: offer,
      telepitheto: reason === null,
      akadaly: reason,
      allapot: phase,
      hiba: failure ?? checkError
    };
  }

  async function run(current: Offer, onReady: () => void): Promise<void> {
    try {
      const bytes = await deps.fetchBytes(current.csomag.url);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      if (sha256 !== current.csomag.sha256.toLowerCase()) {
        throw new Error("A letöltött kódcsomag ujjlenyomata nem egyezik a kiadáséval, ezért nem telepítem. Próbáld újra később.");
      }
      const activePath = join(deps.programDir, "aktiv.json");
      const previous = existsSync(activePath) ? readFileSync(activePath) : null;
      await installCodePackage(bytes, deps.programDir, current.verzio, deps.baseDir);
      const reported = await deps.selfTest(deps.baseDir, deps.programDir);
      if (reported !== current.verzio) {
        // Visszaállás: a korábbi (vagy a telepített) verzió fut tovább, és ezen a gépen többet nem próbálkozunk.
        if (previous === null) {
          rmSync(activePath, { force: true });
        } else {
          writeFileSync(activePath, previous);
        }
        rmSync(join(deps.programDir, current.verzio), { recursive: true, force: true });
        writeFileSync(
          join(deps.programDir, BLOCKED_FILE),
          `${JSON.stringify({ verzio: current.verzio, idopont: deps.now().toISOString(), kimenet: reported.slice(0, 500) })}\n`
        );
        throw new Error(
          "Az új verzió nem indult el ezen a gépen (valószínűleg a rendszer nem engedi a felhasználói mappából futtatni). A régi verzió fut tovább; a frissítést a rendszergazda telepíti."
        );
      }
      phase = "kesz";
      onReady();
    } catch (error) {
      phase = "hiba";
      failure = describeError(error);
    }
  }

  return {
    async view(force = false) {
      if (phase !== "telepites" && phase !== "kesz") {
        await refresh(force);
      }
      return snapshot();
    },
    install(onReady) {
      if (phase === "telepites" || phase === "kesz") {
        return snapshot();
      }
      if (offer === null) {
        throw new Error("Nincs jóváhagyott új verzió.");
      }
      const reason = obstacle();
      if (reason !== null) {
        throw new Error(reason);
      }
      phase = "telepites";
      failure = null;
      void run(offer, onReady);
      return snapshot();
    }
  };
}
