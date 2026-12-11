// A „csak értesítés” postafiókok új leveleiről: a levél NEM töltődik le (nem
// történik átvétel), csak egy jelzés megy a beállított címzettnek. Minden
// levélről egyszer: az elküldött jelzéseket egy JSON-fájl tartja nyilván.

import { existsSync, readFileSync } from "node:fs";

import type { Company } from "./companies.ts";
import { matchByContent, matchByMailbox } from "./companies.ts";
import type { Config } from "./config.ts";
import { isSharedMailbox, sameMailbox, withoutMailboxOwner } from "./mailbox-rules.ts";
import type { MailSender } from "./mailer.ts";
import { composeNotice } from "./mailer.ts";
import { writeFileAtomic } from "./state.ts";
import type { HeldLetter } from "./vendor/tarhely-cli/tarhely/inbox.ts";

interface NoticeLog {
  letters: Record<string, { readonly at: string; readonly to: readonly string[] }>;
}

function load(path: string): NoticeLog {
  if (!existsSync(path)) {
    return { letters: {} };
  }
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<NoticeLog>;
    return { letters: parsed.letters ?? {} };
  } catch {
    return { letters: {} };
  }
}

export interface NotifyReport {
  readonly sent: number;
  readonly failures: readonly string[];
}

/**
 * Kinek menjen a letöltés nélküli értesítés: a „csak értesítés” postafiók
 * címzettjeinek; típus szerinti értesítésnél a postafiókra beállított
 * címzetteknek, különben a céglista szerinti könyvelőnek (közös postafióknál a
 * levél adataiban álló adószám vagy cégnév szerint), végül az alapértelmezett
 * címzettnek.
 */
export function noticeTarget(
  letter: HeldLetter,
  config: Config,
  companies: readonly Company[]
): { readonly to: readonly string[]; readonly company: Company | null } {
  const rule = config.mailboxRules.find((item) => item.mode !== "kihagy" && sameMailbox(item.mailbox, letter.mailbox));
  if (rule !== undefined && rule.recipients.length > 0) {
    return { to: rule.recipients, company: null };
  }
  const row = letter.row;
  const company = isSharedMailbox(letter.mailbox, config)
    ? matchByContent([row.recipient, row.desc, row.senderFull].join("\n"), withoutMailboxOwner(letter.mailbox, companies))
    : (matchByMailbox(letter.mailbox, companies) ??
      matchByContent([row.recipient, row.desc].join("\n"), companies));
  if (company !== null && company.emails.length > 0) {
    return { to: company.emails, company };
  }
  return { to: config.defaultRecipients, company: null };
}

export async function notifyHeldLetters(options: {
  readonly config: Config;
  readonly companies?: readonly Company[];
  readonly held: readonly HeldLetter[];
  readonly path: string;
  readonly sender: MailSender;
  readonly log: (message: string) => void;
  readonly now?: () => Date;
}): Promise<NotifyReport> {
  const { config, log } = options;
  const now = options.now ?? (() => new Date());
  const state = load(options.path);
  const failures: string[] = [];
  let sent = 0;
  for (const letter of options.held) {
    const eid = letter.row.eid;
    if (letter.action !== "notify" || eid === null || state.letters[eid] !== undefined) {
      continue;
    }
    const { to, company } = noticeTarget(letter, config, options.companies ?? []);
    const row = letter.row;
    const who = company === null ? letter.mailbox : `${company.name} (${letter.mailbox})`;
    const mail = composeNotice(to, `Tárhely – értesítés – ${who} – ${row.desc || row.type || "új üzenet"}`.slice(0, 200), [
      `Új üzenet érkezett a(z) ${letter.mailbox} tárhelyére.`,
      ...(company === null ? [] : [`Cég: ${company.name}${company.taxNumber ? ` (${company.taxNumber})` : ""}`]),
      `A beállítás szerint${letter.reason === "" ? "" : ` (${letter.reason})`} a program ezt az üzenetet NEM töltötte le és nem nyitotta meg, tehát az átvétel nem történt meg. Ha kell, a tárhelyen nyisd meg.`,
      `Feladó: ${row.senderFull || row.sender}`,
      `Tárgy: ${row.desc}`,
      `Dokumentum típusa: ${row.type}`,
      `Érkezett: ${row.receivedAt}`,
      `Érkeztetési szám: ${eid}`
    ]);
    try {
      await options.sender.send({ ...mail, bcc: config.bcc }, config.smtp.from);
      state.letters[eid] = { at: now().toISOString(), to };
      writeFileAtomic(options.path, `${JSON.stringify(state, null, 2)}\n`);
      sent += 1;
      log(`Értesítés (letöltés nélkül): ${to.join(", ")} – ${letter.mailbox} – ${row.desc || row.type}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(`${eid} (${letter.mailbox}): ${message}`);
      log(`Értesítés HIBA (${eid}): ${message}`);
    }
  }
  return { sent, failures };
}
