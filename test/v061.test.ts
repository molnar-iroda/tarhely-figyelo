// A 2026-12-08 – 12-10 közötti tesztfutások (Juli) hibái és kérései.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { MailSender, OutgoingMail } from "../src/mailer.ts";
import { isSharedMailbox, matchingType } from "../src/mailbox-rules.ts";
import { noticeTarget, notifyHeldLetters } from "../src/notify.ts";
import { processLetters } from "../src/process.ts";
import type { State } from "../src/state.ts";
import { retryOnAddressConflict } from "../src/vendor/tarhely-cli/tarhely/inbox.ts";
import type { HeldLetter } from "../src/vendor/tarhely-cli/tarhely/inbox.ts";
import { COMPANIES, tempDir, testConfig, writeTarhely } from "./helpers.ts";

function sender(): MailSender & { sent: OutgoingMail[] } {
  const sent: OutgoingMail[] = [];
  return { sent, async send(mail) { sent.push(mail); } };
}

const row = (eid: string, type: string, desc: string, recipient = "") => ({
  eid,
  sender: "NAV",
  senderFull: "Nemzeti Adó- és Vámhivatal",
  recipient,
  type,
  desc,
  receivedAt: "2026-12-10 06:00",
  receivedOn: "2026-12-10",
  size: null
});

describe("üzenettípus-minták: ékezet, rag, egybeírás", () => {
  it("a „Feladás igazolás” is illeszkedik a FeladasiIgazolas típusra", () => {
    assert.equal(matchingType(["Feladás igazolás"], "FeladasiIgazolas", "Feladási igazolás (TMUNK_1.kr)"), "Feladás igazolás");
    assert.equal(matchingType(["feladási igazolás"], "FeladasiIgazolas", ""), "feladási igazolás");
    assert.equal(matchingType(["Ellenőrzés"], "Ellenorzes", "Értesítés ellenőrzésről"), "Ellenőrzés");
    assert.equal(matchingType(["Értesítés ellenőrzésről"], "Ertesites", "Értesítés ellenőrzésről"), "Értesítés ellenőrzésről");
  });

  it("más típusra nem illeszkedik", () => {
    assert.equal(matchingType(["Letöltési igazolás"], "FeladasiIgazolas", "Feladási igazolás"), undefined);
    assert.equal(matchingType(["Ellenőrzés"], "Hatarozat", "Határozat adóbírságról"), undefined);
  });
});

describe("csak értesítés típus szerint (pl. ellenőrzés)", () => {
  it("a céglista szerinti felelős kapja; közös postafióknál a levél adatai szerinti cégé", () => {
    const config = testConfig(tempDir("ertesites-tipus"), { sharedMailboxes: ["11111111"] });
    const own: HeldLetter = { mailbox: "Példa Kft 12345678", row: row("E1", "Ellenorzes", "Értesítés ellenőrzésről"), action: "notify", reason: "" };
    assert.deepEqual(noticeTarget(own, config, COMPANIES).to, ["anna@example.com"]);
    const viaOffice: HeldLetter = {
      mailbox: "Iroda Kft 11111111",
      row: row("E2", "Ellenorzes", "Értesítés ellenőrzésről", "Másik Bt. (87654321-1-13)"),
      action: "notify",
      reason: ""
    };
    assert.deepEqual(noticeTarget(viaOffice, config, COMPANIES).to, ["bela@example.com"]);
    const unknown: HeldLetter = { mailbox: "Iroda Kft 11111111", row: row("E3", "Ellenorzes", "Értesítés ellenőrzésről"), action: "notify", reason: "" };
    assert.deepEqual(noticeTarget(unknown, config, COMPANIES).to, ["iroda@example.com"]);
  });

  it("az értesítés megmondja, hogy nem töltötte le, és miért", async () => {
    const config = testConfig(tempDir("ertesites-tipus"));
    const out = sender();
    const held: HeldLetter[] = [
      { mailbox: "Példa Kft 12345678", row: row("E1", "Ellenorzes", "Értesítés ellenőrzésről"), action: "notify", reason: "csak értesítés típus („Ellenőrzés”)" }
    ];
    const report = await notifyHeldLetters({ config, companies: COMPANIES, held, path: join(config.dataDir, "e.json"), sender: out, log: () => {} });
    assert.equal(report.sent, 1);
    assert.deepEqual(out.sent[0]?.to, ["anna@example.com"]);
    assert.match(out.sent[0]?.subject ?? "", /Példa Kft\./);
    assert.match(out.sent[0]?.text ?? "", /csak értesítés típus/);
    assert.match(out.sent[0]?.text ?? "", /NEM töltötte le/);
  });
});

describe("közös (meghatalmazotti) postafiók", () => {
  it("a tartalom dönt, akkor is, ha a postafióknak saját címzettje vagy céglista-sora van", async () => {
    const office = { name: "Iroda Kft.", taxNumber: "11111111-2-08", torzsszam: "11111111", accountant: "Iroda Felelős", emails: ["iroda-felelos@example.com"], row: 4 };
    const config = testConfig(tempDir("kozos"), {
      skipTypes: [],
      sharedMailboxes: ["11111111"],
      mailboxRules: [{ mailbox: "11111111 - Iroda", mode: "letoltes", recipients: ["mp@example.com"] }]
    });
    assert.equal(isSharedMailbox("Iroda Kft 11111111", config), true);
    const tarhelyDir = join(config.dataDir, "tarhely");
    writeTarhely(tarhelyDir, [
      { eid: "F1", mailbox: "Iroda Kft 11111111", desc: "Tájékoztatás", text: "Címzett: Másik Bt. adószám: 87654321-1-13" },
      { eid: "F2", mailbox: "Iroda Kft 11111111", desc: "Tájékoztatás", text: "általános körlevél" }
    ]);
    const out = sender();
    const statePath = join(config.dataDir, "allapot.json");
    const report = await processLetters({
      config, companies: [...COMPANIES, office], tarhelyDir, statePath, logPath: config.logPath, sender: out, proba: false, log: () => {}
    });
    assert.equal(report.newLetters, 2);
    assert.equal(report.unmatched, 0);
    const to = Object.fromEntries(out.sent.map((mail) => [mail.subject.includes("Másik") ? "F1" : "F2", mail.to]));
    assert.deepEqual(to.F1, ["bela@example.com"]);
    // ha a tartalomból nem derül ki a cég, a postafiókra beállított címzett kapja
    assert.deepEqual(to.F2, ["mp@example.com"]);
    const state = JSON.parse(readFileSync(statePath, "utf8")) as State;
    assert.equal(state.letters.F1?.matchedBy, "tartalom");
  });

  it("a postafiók gazdájának adószáma a tárgyban nem viszi el a levelet (Juli 12-11, INGÉFO)", async () => {
    const owner = { name: "Molnár & Partners Business Solutions Kft.", taxNumber: "27532636-2-08", torzsszam: "27532636", accountant: "MP", emails: ["mp@example.com"], row: 4 };
    const client = { name: "INGÉFO Kft.", taxNumber: "11121079-2-08", torzsszam: "11121079", accountant: "Ingéfo Felelős", emails: ["ingefo@example.com"], row: 5 };
    const config = testConfig(tempDir("kozos-gazda"), { skipTypes: [], sharedMailboxes: ["27532636"] });
    const tarhelyDir = join(config.dataDir, "tarhely");
    writeTarhely(tarhelyDir, [
      {
        eid: "G1",
        mailbox: "27532636 - Molnár & Partners Business Solutions Korlátolt",
        desc: "27532636 - Molnár & Partners Business Solutions Korlátolt - Adóhatósági irat",
        text: "MEGBÍZÓLEVÉL Az ellenőrzés alá vont adózó neve: INGÉFO Kft. Adóazonosító száma: 11121079-2-08"
      }
    ]);
    const out = sender();
    await processLetters({
      config, companies: [owner, client], tarhelyDir, statePath: join(config.dataDir, "allapot.json"), logPath: config.logPath, sender: out, proba: false, log: () => {}
    });
    assert.deepEqual(out.sent[0]?.to, ["ingefo@example.com"]);

    const held: HeldLetter = {
      mailbox: "27532636 - Molnár & Partners Business Solutions Korlátolt",
      row: row("G2", "Ellenorzes", "27532636 - Molnár & Partners Business Solutions Korlátolt - Értesítés ellenőrzésről"),
      action: "notify",
      reason: ""
    };
    // a tárgyból csak a gazda adószáma derül ki: nem a gazda felelőse, hanem az alapértelmezett címzett kapja
    assert.deepEqual(noticeTarget(held, config, [owner, client]).to, ["iroda@example.com"]);
  });

  it("a postafiókra beállított címzettnek küldött levél nem „NINCS FELELŐS”", async () => {
    const config = testConfig(tempDir("cimzett"), {
      skipTypes: [],
      mailboxRules: [{ mailbox: "99999999", mode: "letoltes", recipients: ["kati@example.com"] }]
    });
    const tarhelyDir = join(config.dataDir, "tarhely");
    writeTarhely(tarhelyDir, [{ eid: "N1", mailbox: "Ismeretlen Zrt 99999999", desc: "Végzés", text: "" }]);
    const out = sender();
    const report = await processLetters({
      config, companies: COMPANIES, tarhelyDir, statePath: join(config.dataDir, "allapot.json"), logPath: config.logPath, sender: out, proba: false, log: () => {}
    });
    assert.equal(report.unmatched, 0);
    assert.deepEqual(out.sent[0]?.to, ["kati@example.com"]);
    assert.doesNotMatch(out.sent[0]?.subject ?? "", /NINCS FELELŐS/);
  });
});

describe("address-id elcsúszás", () => {
  const mailbox = { index: 3, name: "Minta 13995858", slug: "minta", addressId: "67518e2786aa" };
  const conflict = () => new Error("A portál másképp viselkedik: address-id ütközés (13995858)");

  it("újraválasztja a postafiókot, és egyszer újrapróbálja", async () => {
    let calls = 0;
    let reselected = 0;
    const result = await retryOnAddressConflict(
      { page: null as never, sniffed: null as never },
      mailbox,
      () => {},
      async () => {
        calls += 1;
        if (calls === 1) {
          throw conflict();
        }
        return "ok";
      },
      async () => { reselected += 1; }
    );
    assert.equal(result, "ok");
    assert.equal(reselected, 1);
  });

  it("második ütközésnél és más hibánál nem próbálkozik tovább", async () => {
    await assert.rejects(
      retryOnAddressConflict({ page: null as never, sniffed: null as never }, mailbox, () => {}, async () => { throw conflict(); }, async () => {}),
      /address-id ütközés/
    );
    let reselected = 0;
    await assert.rejects(
      retryOnAddressConflict({ page: null as never, sniffed: null as never }, mailbox, () => {}, async () => { throw new Error("HTTP 500"); }, async () => { reselected += 1; }),
      /HTTP 500/
    );
    assert.equal(reselected, 0);
  });
});
