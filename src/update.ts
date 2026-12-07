// Frissítés a programon belül. Csak olyan kiadást ajánlunk fel, amelyet a
// rendszergazda (Attila) jóváhagyott: a jóváhagyás után a kiadás-folyamat egy
// „jovahagyas.json” fájlt tesz a kiadáshoz, és a program csak az ilyen kiadásokat
// látja. A telepítőt letöltjük, az ujjlenyomatát (SHA-256) a GitHub által közölt
// értékkel ellenőrizzük, majd egy különálló segédfolyamat a felület leállása után
// telepíti (Windows: csendes telepítés; Mac: az alkalmazás cseréje), és újra
// megnyitja a felületet. A beállítások és a letöltött levelek nem a program
// mappájában vannak, így megmaradnak.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { describeError } from "./errors.ts";

export const REPO = "molnar-iroda/tarhely-figyelo";
export const APPROVAL_ASSET = "jovahagyas.json";
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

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
  readonly published_at?: string | null;
  readonly assets: readonly ReleaseAsset[];
}

export interface Approval {
  readonly verzio: string;
  readonly jovahagyta: string;
  readonly idopont: string;
}

export interface Offer {
  readonly verzio: string;
  readonly jegyzet: string;
  readonly oldal: string;
  readonly jovahagyta: string;
  readonly jovahagyasIdeje: string;
  readonly telepito: { readonly nev: string; readonly url: string; readonly meret: number; readonly sha256: string };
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

/** A gépnek megfelelő telepítő neve (a telepito.yml kiadás-lépése így nevezi el). */
export function installerNameFor(platform: NodeJS.Platform, arch: string, version: string): string | null {
  if (platform === "win32") {
    return `Tarhely-figyelo-Windows-${version}.exe`;
  }
  if (platform === "darwin") {
    return `Tarhely-figyelo-Mac-${arch === "arm64" ? "AppleSilicon" : "Intel"}-${version}.dmg`;
  }
  return null;
}

function parseApproval(value: unknown, version: string): Approval | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.verzio !== "string" || record.verzio.replace(/^v/, "") !== version) {
    return null;
  }
  return {
    verzio: version,
    jovahagyta: typeof record.jovahagyta === "string" && record.jovahagyta !== "" ? record.jovahagyta : "ismeretlen",
    idopont: typeof record.idopont === "string" ? record.idopont : ""
  };
}

export type FetchJson = (url: string) => Promise<unknown>;

/**
 * A legújabb jóváhagyott kiadás, ha újabb a futó verziónál, és van hozzá telepítő
 * erre a gépre; különben null.
 */
export async function findApprovedUpdate(
  current: string,
  fetchJson: FetchJson,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): Promise<Offer | null> {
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
    const name = installerNameFor(platform, arch, version);
    const installer = release.assets.find((asset) => asset.name === name);
    const sha256 = installer?.digest?.startsWith("sha256:") ? installer.digest.slice("sha256:".length) : null;
    if (approvalAsset === undefined || installer === undefined || sha256 === null) {
      continue;
    }
    const approval = parseApproval(await fetchJson(approvalAsset.browser_download_url), version);
    if (approval === null) {
      continue;
    }
    return {
      verzio: version,
      jegyzet: (release.body ?? "").split(/\n---\n/)[0]?.trim() ?? "",
      oldal: release.html_url,
      jovahagyta: approval.jovahagyta,
      jovahagyasIdeje: approval.idopont,
      telepito: { nev: installer.name, url: installer.browser_download_url, meret: installer.size, sha256 }
    };
  }
  return null;
}

export async function defaultFetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: { accept: "application/vnd.github+json", "user-agent": "tarhely-figyelo" },
    signal: AbortSignal.timeout(20_000)
  });
  if (!response.ok) {
    throw new Error(`A frissítések lekérdezése nem sikerült (HTTP ${response.status}).`);
  }
  return response.json();
}

export type Download = (url: string, destination: string, onProgress: (done: number) => void) => Promise<string>;

/** Letölti a fájlt, és visszaadja a SHA-256 ujjlenyomatát (hexában). */
export async function defaultDownload(url: string, destination: string, onProgress: (done: number) => void): Promise<string> {
  const response = await fetch(url, { headers: { "user-agent": "tarhely-figyelo" }, redirect: "follow" });
  if (!response.ok || response.body === null) {
    throw new Error(`A telepítő letöltése nem sikerült (HTTP ${response.status}).`);
  }
  const hash = createHash("sha256");
  let done = 0;
  const source = Readable.fromWeb(response.body as import("node:stream/web").ReadableStream<Uint8Array>);
  source.on("data", (chunk: Buffer) => {
    hash.update(chunk);
    done += chunk.length;
    onProgress(done);
  });
  await pipeline(source, createWriteStream(destination));
  return hash.digest("hex");
}

/** Hol és hogyan telepíthető a frissítés ezen a gépen; ha sehogy, az ok. */
export function installTarget(projectDir: string, platform: NodeJS.Platform): { ok: true; appDir: string } | { ok: false; reason: string } {
  if (!existsSync(join(projectDir, "telepitett.txt"))) {
    return { ok: false, reason: "Ez nem telepített példány (fejlesztői mappából fut), itt git-tel frissíts." };
  }
  if (platform === "win32") {
    return { ok: true, appDir: projectDir };
  }
  if (platform === "darwin") {
    const appDir = resolve(projectDir, "..", "..");
    if (!appDir.endsWith(".app")) {
      return { ok: false, reason: "Nem találom a Tarhely-figyelo.app alkalmazást." };
    }
    try {
      accessSync(dirname(appDir), constants.W_OK);
    } catch {
      return {
        ok: false,
        reason: `Ezen a felhasználón nincs írási jog a(z) ${dirname(appDir)} mappához, ezért a frissítést rendszergazdának kell telepítenie.`
      };
    }
    return { ok: true, appDir };
  }
  return { ok: false, reason: "Ezen a rendszeren a programon belüli frissítés nem támogatott." };
}

const psQuote = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** A telepítést végző segédfolyamat parancsa: megvárja a felület leállását, telepít, és újra megnyitja a felületet. */
export function installerCommand(
  platform: NodeJS.Platform,
  file: string,
  appDir: string,
  waitPid: number,
  logFile: string
): { command: string; args: string[] } {
  if (platform === "win32") {
    // /MERGETASKS=!utemezes: a meglévő ütemezéshez nem nyúl (az előző telepítéskor választott
    // „asztali ikon” megmarad). A telepítő felhasználónként telepít, rendszergazdai jog nem kell.
    const script = [
      `Wait-Process -Id ${waitPid} -Timeout 120 -ErrorAction SilentlyContinue`,
      `$p = Start-Process -FilePath ${psQuote(file)} -ArgumentList '/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/MERGETASKS=!utemezes',${psQuote(`/LOG=${logFile}`)} -Wait -PassThru`,
      `Start-Process -FilePath 'wscript.exe' -ArgumentList ${psQuote(`"${join(appDir, "felulet.vbs")}"`)}`
    ].join("; ");
    return { command: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-Command", script] };
  }
  // macOS: a DMG-ből az új alkalmazást a régi mellé másoljuk, aztán cseréljük; ha a csere
  // nem sikerül, a régi marad. A letöltést a program végezte (nem böngésző), így nincs
  // karanténjelzés, a Gatekeeper nem kérdez rá.
  const script = `
pid="$1"; dmg="$2"; app="$3"; log="$4"
exec >>"$log" 2>&1
echo "== $(date) frissítés: $dmg"
while kill -0 "$pid" 2>/dev/null; do sleep 1; done
mnt="$(mktemp -d /tmp/tarhely-frissites.XXXXXX)"
if hdiutil attach -nobrowse -readonly -noautoopen -mountpoint "$mnt" "$dmg"; then
  rm -rf "$app.uj" "$app.regi"
  if ditto "$mnt/Tarhely-figyelo.app" "$app.uj" && mv "$app" "$app.regi"; then
    if mv "$app.uj" "$app"; then rm -rf "$app.regi"; echo "kész"; else mv "$app.regi" "$app"; echo "a csere nem sikerült, a régi verzió maradt"; fi
  else
    rm -rf "$app.uj"; echo "a másolás nem sikerült, a régi verzió maradt"
  fi
  hdiutil detach "$mnt" -quiet || hdiutil detach "$mnt" -force -quiet
else
  echo "a DMG nem csatolható"
fi
rmdir "$mnt" 2>/dev/null
xattr -dr com.apple.quarantine "$app" 2>/dev/null
open "$app"
`;
  return { command: "/bin/sh", args: ["-c", script, "tarhely-frissites", String(waitPid), file, appDir, logFile] };
}

export type UpdatePhase = "nincs" | "letoltes" | "telepites" | "hiba";

export interface UpdateView {
  readonly jelenlegi: string;
  readonly ellenorizve: string | null;
  readonly ajanlat: Offer | null;
  readonly telepitheto: boolean;
  readonly akadaly: string | null;
  readonly allapot: UpdatePhase;
  readonly letoltve: number;
  readonly hiba: string | null;
}

export interface UpdaterDeps {
  readonly current: string;
  readonly projectDir: string;
  /** Ide kerül a letöltött telepítő és a telepítés naplója. */
  readonly workDir: string;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly fetchJson: FetchJson;
  readonly download: Download;
  readonly spawnDetached: (command: string, args: string[]) => void;
  readonly now: () => Date;
  readonly pid: number;
}

export interface Updater {
  view(force?: boolean): Promise<UpdateView>;
  /** Letölti és ellenőrzi a telepítőt, elindítja a segédfolyamatot; utána a felületnek le kell állnia. */
  install(onReady: () => void): UpdateView;
}

export function defaultSpawnDetached(command: string, args: string[]): void {
  spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true }).unref();
}

export function createUpdater(deps: UpdaterDeps): Updater {
  let checkedAt: Date | null = null;
  let offer: Offer | null = null;
  let checkError: string | null = null;
  let phase: UpdatePhase = "nincs";
  let downloaded = 0;
  let failure: string | null = null;

  async function refresh(force: boolean): Promise<void> {
    const now = deps.now();
    if (!force && checkedAt !== null && now.getTime() - checkedAt.getTime() < CHECK_INTERVAL_MS) {
      return;
    }
    checkedAt = now;
    try {
      offer = await findApprovedUpdate(deps.current, deps.fetchJson, deps.platform, deps.arch);
      checkError = null;
    } catch (error) {
      checkError = describeError(error);
    }
  }

  function snapshot(): UpdateView {
    const target = installTarget(deps.projectDir, deps.platform);
    return {
      jelenlegi: deps.current,
      ellenorizve: checkedAt?.toISOString() ?? null,
      ajanlat: offer,
      telepitheto: target.ok,
      akadaly: target.ok ? null : target.reason,
      allapot: phase,
      letoltve: downloaded,
      hiba: failure ?? checkError
    };
  }

  async function run(current: Offer, appDir: string, onReady: () => void): Promise<void> {
    try {
      mkdirSync(deps.workDir, { recursive: true });
      for (const old of readdirSync(deps.workDir)) {
        if (old !== basename(current.telepito.nev) && /\.(exe|dmg|resz)$/.test(old)) {
          rmSync(join(deps.workDir, old), { force: true });
        }
      }
      const file = join(deps.workDir, basename(current.telepito.nev));
      const partial = `${file}.resz`;
      const sha256 = await deps.download(current.telepito.url, partial, (done) => {
        downloaded = done;
      });
      if (sha256.toLowerCase() !== current.telepito.sha256.toLowerCase()) {
        rmSync(partial, { force: true });
        throw new Error("A letöltött telepítő ujjlenyomata nem egyezik a kiadáséval, ezért nem telepítem. Próbáld újra később.");
      }
      renameSync(partial, file);
      phase = "telepites";
      const { command, args } = installerCommand(deps.platform, file, appDir, deps.pid, join(deps.workDir, "frissites.log"));
      deps.spawnDetached(command, args);
      onReady();
    } catch (error) {
      phase = "hiba";
      failure = describeError(error);
    }
  }

  return {
    async view(force = false) {
      if (phase !== "letoltes" && phase !== "telepites") {
        await refresh(force);
      }
      return snapshot();
    },
    install(onReady) {
      if (phase === "letoltes" || phase === "telepites") {
        return snapshot();
      }
      const target = installTarget(deps.projectDir, deps.platform);
      if (offer === null) {
        throw new Error("Nincs jóváhagyott új verzió.");
      }
      if (!target.ok) {
        throw new Error(target.reason);
      }
      phase = "letoltes";
      downloaded = 0;
      failure = null;
      void run(offer, target.appDir, onReady);
      return snapshot();
    }
  };
}
