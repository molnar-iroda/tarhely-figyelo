// A beérkezett levelek listázása és letöltése postafiókonként.
//
// A letöltés levelenként külön mappát ad (`<out>/<postafiók>/<dátum>_<eid>_<leírás>/`)
// az eredeti fájllal, a kibontott tartalommal és egy meta.json-nal, és minden
// sikeres levelet azonnal az index.jsonl-be ír — így egy félbeszakadt futás után
// a következő ott folytatja, ahol abbamaradt.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { extractIfZip } from "../extract.ts";
import type { StepFn } from "../kau/login.ts";
import type { Session } from "../session.ts";
import { appendIndex, type IndexEntry, knownIds, readIndex } from "../store/index.ts";
import {
  apiDetail,
  apiList,
  downloadLetter,
  isNewLetter,
  type LetterRow,
  type MailboxRef,
  readQuotaPercent,
  slugify
} from "./api.ts";
import { switchMailbox } from "./mailbox.ts";

export interface ListedLetter extends LetterRow {
  readonly mailbox: string;
  readonly isNew: boolean;
}

export interface ListOptions {
  readonly mailboxes: readonly MailboxRef[];
  readonly since: string | null;
  readonly outDir: string | null;
  readonly step: StepFn;
}

export async function listLetters(session: Session, options: ListOptions): Promise<ListedLetter[]> {
  const known = options.outDir === null ? new Set<string>() : knownIds(readIndex(options.outDir));
  const out: ListedLetter[] = [];
  for (const mailbox of options.mailboxes) {
    let rows: LetterRow[];
    try {
      rows = await withMailbox(session, mailbox, options.step, () =>
        apiList(session.page, session.sniffed, mailbox)
      );
    } catch (error) {
      // Listázásnál egy postafiók hibája csak kimarad, a többi listája kell.
      options.step("postafiok", false, `${mailbox.name}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    options.step("lista", true, `${mailbox.name}: ${rows.length} üzenet`);
    for (const row of rows) {
      out.push({ ...row, mailbox: mailbox.name, isNew: isNewLetter(row, known, options.since) });
    }
  }
  return out;
}

/** Mi legyen egy új levéllel: letöltés, vagy letöltés (átvétel) nélkül csak jelzés / kihagyás. */
export type RowDecision =
  | { readonly action: "download" }
  | { readonly action: "notify" | "skip"; readonly reason: string };

export interface DownloadOptions extends ListOptions {
  readonly outDir: string;
  readonly max: number;
  readonly extract: boolean;
  readonly now?: () => Date;
  /** Letöltés előtti döntés levelenként; alapértelmezés: minden új levél letöltése. */
  readonly decide?: (mailbox: MailboxRef, row: LetterRow) => RowDecision;
  /** Ennyi egymás utáni postafiók-hiba után a futás leáll (valószínűleg a munkamenet szakadt meg). */
  readonly maxConsecutiveMailboxFailures?: number;
}

export interface HeldLetter {
  readonly mailbox: string;
  readonly row: LetterRow;
  readonly action: "notify" | "skip";
  readonly reason: string;
}

export interface MailboxReport {
  readonly mailbox: string;
  readonly total: number;
  readonly fresh: number;
  readonly downloaded: number;
  readonly failed: number;
  readonly quotaPercent: number | null;
}

export interface DownloadResult {
  readonly downloaded: number;
  readonly failed: number;
  readonly skippedByLimit: number;
  readonly mailboxes: readonly MailboxReport[];
  readonly letters: readonly IndexEntry[];
  readonly failures: readonly { eid: string; mailbox: string; error: string }[];
  /** Letöltés nélkül hagyott új levelek (csak értesítés vagy kihagyott típus). */
  readonly held: readonly HeldLetter[];
  /** Postafiókok, amelyeket hiba miatt ebben a futásban nem sikerült feldolgozni. */
  readonly mailboxFailures: readonly { mailbox: string; error: string }[];
}

export async function downloadNewLetters(
  session: Session,
  options: DownloadOptions
): Promise<DownloadResult> {
  const known = knownIds(readIndex(options.outDir));
  const now = options.now ?? (() => new Date());
  const letters: IndexEntry[] = [];
  const failures: { eid: string; mailbox: string; error: string }[] = [];
  const reports: MailboxReport[] = [];
  let remaining = options.max;
  let skippedByLimit = 0;

  const held: HeldLetter[] = [];
  const mailboxFailures: { mailbox: string; error: string }[] = [];
  const maxConsecutive = options.maxConsecutiveMailboxFailures ?? 3;
  let consecutive = 0;

  for (const mailbox of options.mailboxes) {
    let rows: LetterRow[];
    let quotaPercent: number | null;
    try {
      rows = await withMailbox(session, mailbox, options.step, () =>
        apiList(session.page, session.sniffed, mailbox)
      );
      quotaPercent = await readQuotaPercent(session.page, session.sniffed, mailbox);
      consecutive = 0;
    } catch (error) {
      // Egy postafiók hibája nem viszi el a futást: a többi postafiók feldolgozása
      // folytatódik, ez pedig a következő futáson újra sorra kerül. Ha sorban több
      // is elbukik, valószínűleg a munkamenet szakadt meg: akkor leállunk.
      const message = error instanceof Error ? error.message : String(error);
      mailboxFailures.push({ mailbox: mailbox.name, error: message });
      options.step("postafiok", false, `${mailbox.name}: ${message}`);
      consecutive += 1;
      if (consecutive >= maxConsecutive) {
        throw error;
      }
      continue;
    }
    const newRows = rows.filter((row) => isNewLetter(row, known, options.since));
    const fresh: LetterRow[] = [];
    for (const row of newRows) {
      const decision = options.decide?.(mailbox, row) ?? { action: "download" };
      if (decision.action === "download") {
        fresh.push(row);
      } else {
        held.push({ mailbox: mailbox.name, row, action: decision.action, reason: decision.reason });
      }
    }
    options.step(
      "lista",
      true,
      `${mailbox.name}: ${rows.length} üzenet, ${newRows.length} új` +
        (newRows.length > fresh.length ? `, ebből ${newRows.length - fresh.length} letöltés nélkül` : "")
    );

    let downloaded = 0;
    let failed = 0;
    for (const row of fresh) {
      if (remaining <= 0) {
        skippedByLimit += 1;
        continue;
      }
      const eid = row.eid as string;
      try {
        const entry = await retryOnAddressConflict(session, mailbox, options.step, () =>
          downloadOne(session, mailbox, row, eid, options, now)
        );
        appendIndex(options.outDir, entry);
        known.add(eid);
        letters.push(entry);
        downloaded += 1;
        remaining -= 1;
        options.step("letoltes", true, `${eid} → ${entry.dir}`);
      } catch (error) {
        // Egy levél bukása nem viszi el a futást: a többi letöltése folytatódik,
        // és a kihagyott levél a következő futáson újra jelöltté válik.
        const message = error instanceof Error ? error.message : String(error);
        failures.push({ eid, mailbox: mailbox.name, error: message });
        failed += 1;
        options.step("letoltes", false, `${eid}: ${message}`);
      }
    }
    reports.push({
      mailbox: mailbox.name,
      total: rows.length,
      fresh: fresh.length,
      downloaded,
      failed,
      quotaPercent
    });
  }

  return {
    downloaded: letters.length,
    failed: failures.length,
    skippedByLimit,
    mailboxes: reports,
    letters,
    failures,
    held,
    mailboxFailures
  };
}

/**
 * A portál a háttérben (pl. a választó olvasatlan-számlálójához) a többi
 * postafiók azonosítójával is küld kéréseket, így a lesett address-id egy-egy
 * pillanatra elcsúszhat. Ilyenkor az apiHeaders biztonsági ellenőrzése megáll
 * (rossz azonosítóval egy MÁSIK postafiók irata jönne); mi pedig újra
 * kiválasztjuk a postafiókot, és egyszer újrapróbáljuk.
 */
export function isAddressConflict(error: unknown): boolean {
  return error instanceof Error && error.message.includes("address-id ütközés");
}

export async function retryOnAddressConflict<T>(
  session: Pick<Session, "page" | "sniffed">,
  mailbox: MailboxRef,
  step: StepFn,
  action: () => Promise<T>,
  reselect: () => Promise<void> = () => switchMailbox(session.page, session.sniffed, mailbox, step)
): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (!isAddressConflict(error)) {
      throw error;
    }
    step("postafiok", true, `${mailbox.name}: address-id elcsúszott, újraválasztás`);
    await reselect();
    return action();
  }
}

async function withMailbox<T>(
  session: Session,
  mailbox: MailboxRef,
  step: StepFn,
  action: () => Promise<T>
): Promise<T> {
  const select = () => switchMailbox(session.page, session.sniffed, mailbox, step);
  await retryOnAddressConflict(session, mailbox, step, select, select);
  return retryOnAddressConflict(session, mailbox, step, action, select);
}

async function downloadOne(
  session: Session,
  mailbox: MailboxRef,
  row: LetterRow,
  eid: string,
  options: DownloadOptions,
  now: () => Date
): Promise<IndexEntry> {
  const detail = await apiDetail(session.page, session.sniffed, mailbox, eid);
  const file = await downloadLetter(session.page, session.sniffed, mailbox, eid, detail.fileName);

  const label = slugify(row.desc || row.type || "level").slice(0, 40);
  const dir = join(mailbox.slug, `${row.receivedOn || "ismeretlen-datum"}_${eid}_${label}`);
  const absolute = join(options.outDir, dir);
  // A hivatalos iratokat tartalmazó mappa csak a tulajdonos számára érhető el.
  mkdirSync(absolute, { recursive: true, mode: 0o700 });
  writeFileSync(join(absolute, file.name), file.bytes, { mode: 0o600 });

  // Túl nagy zipnél a levelet nem hagyjuk letöltési hibában (az minden
  // futáskor újra hibát adna): a zip a mappában marad, és a könyvelő
  // értesítést kap róla, hogy a gépen találja.
  const { extracted, extractError } = extractIfZip(file.bytes, join(absolute, "kibontva"), options.extract);

  const entry: IndexEntry = {
    eid,
    mailbox: mailbox.name,
    receivedOn: row.receivedOn,
    receivedAt: row.receivedAt,
    sender: row.senderFull || row.sender,
    type: row.type,
    desc: row.desc,
    referencedRegistrationNumber: detail.referencedRegistrationNumber,
    note: detail.note,
    dir,
    file: file.name,
    extracted: extracted.map((name) => join("kibontva", name)),
    ...(extractError === null ? {} : { extractError }),
    downloadedAt: now().toISOString()
  };
  writeFileSync(join(absolute, "meta.json"), `${JSON.stringify(entry, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  });
  return entry;
}
