// A v0.5.1 javításainak szélső esetei: a túl nagy zip és az egy céghez
// tartozó több értesítendő kolléga. Minden cég, név és cím kitalált.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import ExcelJS from "exceljs";
import { zipSync } from "fflate";

import { loadCompanyList, matchByMailbox } from "../src/companies.ts";
import { parseConfig } from "../src/config.ts";
import { composeNotice, fileSender, type MailSender, type OutgoingMail } from "../src/mailer.ts";
import { processLetters } from "../src/process.ts";
import { extractIfZip, extractZip, ZipTooLargeError } from "../src/vendor/tarhely-cli/extract.ts";
import { tempDir, testConfig, writeTarhely } from "./helpers.ts";

async function companyList(rows: readonly (readonly unknown[])[]): Promise<string> {
  const path = join(tempDir("ceglista"), "lista.xlsx");
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Ügyfelek");
  for (const row of rows) {
    sheet.addRow([...row]);
  }
  await workbook.xlsx.writeFile(path);
  return path;
}

function collectingSender(): MailSender & { sent: OutgoingMail[] } {
  const sent: OutgoingMail[] = [];
  return {
    sent,
    async send(mail) {
      sent.push(mail);
    }
  };
}

describe("szélső esetek: több kolléga egy cégnél", () => {
  it("egy cellában pontosvessző, vessző, sortörés és mailto: is", async () => {
    const path = await companyList([
      ["Cég neve", "Adószám", "Könyvelő", "Könyvelő e-mail"],
      ["Példa Kft.", "12345678-2-41", "Minta Anna", "anna@example.com; bela@example.com,cili@example.com\nmailto:dora@example.com"]
    ]);
    const { companies, warnings } = await loadCompanyList(path);
    assert.deepEqual(warnings, []);
    assert.deepEqual(companies[0]?.emails, ["anna@example.com", "bela@example.com", "cili@example.com", "dora@example.com"]);
  });

  it("ismétlődő sor más adószám-formátummal (csak törzsszám) is összevonódik", async () => {
    const path = await companyList([
      ["Cég neve", "Adószám", "Könyvelő", "Könyvelő e-mail"],
      ["Példa Kft.", "12345678-2-41", "Minta Anna", "anna@example.com"],
      ["Példa Korlátolt Felelősségű Társaság", "12345678", "Teszt Cili", "cili@example.com"]
    ]);
    const { companies, warnings } = await loadCompanyList(path);
    assert.equal(companies.length, 1);
    assert.deepEqual(companies[0]?.emails, ["anna@example.com", "cili@example.com"]);
    // a cégforma kiírva is ugyanaz a név: nincs figyelmeztetés
    assert.deepEqual(warnings, []);
  });

  it("ha az ismétlődő sorban nincs érvényes cím, az első sor címei maradnak", async () => {
    const path = await companyList([
      ["Cég neve", "Adószám", "Könyvelő", "Könyvelő e-mail"],
      ["Példa Kft.", "12345678-2-41", "Minta Anna", "anna@example.com"],
      ["Példa Kft.", "12345678-2-41", "Teszt Cili", "nem-email"]
    ]);
    const { companies, warnings } = await loadCompanyList(path);
    assert.equal(companies.length, 1);
    assert.deepEqual(companies[0]?.emails, ["anna@example.com"]);
    assert.equal(companies[0]?.accountant, "Minta Anna");
    assert.ok(warnings.some((warning) => warning.includes("érvénytelen e-mail cím: nem-email")));
  });

  it("ha az első sorban nincs cím, a második sor lesz a cég", async () => {
    const path = await companyList([
      ["Cég neve", "Adószám", "Könyvelő", "Könyvelő e-mail"],
      ["Példa Kft.", "12345678-2-41", "Minta Anna", ""],
      ["Példa Kft.", "12345678-2-41", "Teszt Cili", "cili@example.com"]
    ]);
    const { companies } = await loadCompanyList(path);
    assert.equal(companies.length, 1);
    assert.deepEqual(companies[0]?.emails, ["cili@example.com"]);
    assert.equal(companies[0]?.accountant, "Teszt Cili");
  });

  it("adószám nélküli ismétlődő sorok a cégnév alapján összevonódnak (különben egyik sem illeszkedne)", async () => {
    const path = await companyList([
      ["Cég neve", "Könyvelő", "Könyvelő e-mail"],
      ["Példa Kft.", "Minta Anna", "anna@example.com"],
      ["Példa Kft", "Teszt Cili", "cili@example.com"]
    ]);
    const { companies } = await loadCompanyList(path);
    assert.equal(companies.length, 1);
    assert.deepEqual(companies[0]?.emails, ["anna@example.com", "cili@example.com"]);
    assert.equal(matchByMailbox("Példa Kft 12345678", companies), companies[0]);
  });

  it("az ügyfél saját e-mail oszlopára nem megy levél", async () => {
    const path = await companyList([
      ["Cég neve", "Ügyfél e-mail", "Adószám", "Könyvelő", "Könyvelő e-mail", "Könyvelő 2 e-mail"],
      ["Példa Kft.", "ugyvezeto@pelda.example", "12345678-2-41", "Minta Anna", "anna@example.com", "bela@example.com"]
    ]);
    const { companies, warnings } = await loadCompanyList(path);
    assert.deepEqual(companies[0]?.emails, ["anna@example.com", "bela@example.com"]);
    assert.ok(warnings.some((warning) => warning.includes("„Ügyfél e-mail”") && warning.includes("nem használom")));
  });

  it("ha csak egy általános e-mail oszlop van, azt használja (régi viselkedés)", async () => {
    const path = await companyList([
      ["Cég neve", "Adószám", "E-mail"],
      ["Példa Kft.", "12345678-2-41", "anna@example.com"]
    ]);
    const { companies, warnings } = await loadCompanyList(path);
    assert.deepEqual(companies[0]?.emails, ["anna@example.com"]);
    assert.deepEqual(warnings, []);
  });

  it("a feldolgozás mindkét kollégának egy levélben küld, a postafiók-szabály címzettje viszont felülírja", async () => {
    const base = tempDir("tobb-kollega");
    const path = await companyList([
      ["Cég neve", "Adószám", "Könyvelő", "Könyvelő e-mail"],
      ["Példa Kft.", "12345678-2-41", "Minta Anna", "anna@example.com"],
      ["Példa Kft.", "12345678-2-41", "Teszt Cili", "cili@example.com"],
      ["Másik Bt.", "87654321-1-13", "Teszt Béla", "bela@example.com"],
      ["Másik Bt.", "87654321-1-13", "Teszt Dóra", "dora@example.com"]
    ]);
    const { companies } = await loadCompanyList(path);
    const config = testConfig(base, {
      mailboxRules: [{ mailbox: "87654321 - Másik Bt.", mode: "letoltes", recipients: ["csak.ide@example.com"] }]
    });
    const tarhelyDir = join(config.dataDir, "tarhely");
    writeTarhely(tarhelyDir, [
      { eid: "A1", mailbox: "12345678 (Példa Kft)", desc: "Végzés", text: "8 napon belül" },
      { eid: "B2", mailbox: "Másik Bt. 87654321", desc: "Végzés", text: "8 napon belül" }
    ]);
    const sender = collectingSender();
    await processLetters({
      config,
      companies,
      tarhelyDir,
      statePath: join(config.dataDir, "allapot.json"),
      logPath: config.logPath,
      sender,
      proba: false,
      log: () => {}
    });
    assert.equal(sender.sent.length, 2);
    assert.deepEqual(sender.sent[0]?.to, ["anna@example.com", "cili@example.com"]);
    assert.match(sender.sent[0]?.text ?? "", /Felelős könyvelő:\s+Minta Anna, Teszt Cili/);
    assert.deepEqual(sender.sent[1]?.to, ["csak.ide@example.com"]);
  });
});

describe("szélső esetek: túl nagy zip", () => {
  it("2000-nél több bejegyzés: ZipTooLargeError, semmi nem kerül ki", () => {
    const dir = tempDir("zip-sok");
    const files: Record<string, Uint8Array> = {};
    for (let index = 0; index < 2001; index += 1) {
      files[`f${index}.txt`] = new Uint8Array([65]);
    }
    assert.throws(() => extractZip(Buffer.from(zipSync(files)), dir), ZipTooLargeError);
    assert.deepEqual(readdirSync(dir), []);
  });

  it("extractIfZip: túl nagy zipnél nem dob, az okot visszaadja", () => {
    const dir = join(tempDir("zip-nagy"), "kibontva");
    const zip = Buffer.from(zipSync({ "nagy.bin": new Uint8Array(201 * 1024 * 1024) }, { level: 9 }));
    const result = extractIfZip(zip, dir, true);
    assert.deepEqual(result.extracted, []);
    assert.match(result.extractError ?? "", /200 MB/);
    assert.equal(existsSync(dir), false);
  });

  it("extractIfZip: gyanús útvonal továbbra is hiba (nem csúszik át értesítésként)", () => {
    const dir = tempDir("zip-gyanus");
    const zip = Buffer.from(zipSync({ "../kint.txt": new Uint8Array([65]) }));
    assert.throws(() => extractIfZip(zip, dir, true), (error: unknown) => !(error instanceof ZipTooLargeError));
  });

  it("extractIfZip: kis zipet kibont, nem zipet és kikapcsolt kibontást békén hagy", () => {
    const dir = tempDir("zip-kicsi");
    const zip = Buffer.from(zipSync({ "a/b.pdf": new Uint8Array([1, 2, 3]) }));
    assert.equal(extractIfZip(zip, dir, true).extracted.length, 1);
    assert.deepEqual(extractIfZip(zip, tempDir("zip-ki"), false), { extracted: [], extractError: null });
    assert.deepEqual(extractIfZip(Buffer.from("%PDF-1.4"), dir, true), { extracted: [], extractError: null });
  });

  async function processBigZip(maxAttachmentMb: number) {
    const base = tempDir("nagy-zip");
    const config = testConfig(base, { maxAttachmentMb });
    const tarhelyDir = join(config.dataDir, "tarhely");
    const [entry] = writeTarhely(tarhelyDir, [
      { eid: "Z1", mailbox: "27532636 (Minta Quality Kft)", desc: "Iratbetekintés", text: "" }
    ]);
    assert.ok(entry !== undefined);
    // a letöltő a zipet hagyja a mappában, kibontás nélkül
    writeFileSync(join(tarhelyDir, entry.dir, "irat.zip"), Buffer.alloc(2 * 1024 * 1024, 1));
    const index = { ...entry, file: "irat.zip", extracted: [], extractError: "A zip kibontott mérete meghaladja a 200 MB-os korlátot." };
    writeFileSync(join(tarhelyDir, "index.jsonl"), `${JSON.stringify(index)}\n`);
    const companies = [
      { name: "Minta Quality Kft.", taxNumber: "27532636-2-43", torzsszam: "27532636", accountant: "Minta Anna, Teszt Cili", emails: ["anna@example.com", "cili@example.com"], row: 2 }
    ];
    const sender = collectingSender();
    const logs: string[] = [];
    const report = await processLetters({
      config,
      companies,
      tarhelyDir,
      statePath: join(config.dataDir, "allapot.json"),
      logPath: config.logPath,
      sender,
      proba: false,
      log: (message) => logs.push(message)
    });
    return { report, sender, logs };
  }

  it("a kibontatlan zip értesítést ad mindkét kollégának, a zip csatolva, ha belefér", async () => {
    const { report, sender } = await processBigZip(20);
    assert.equal(report.emailed, 1);
    assert.deepEqual(report.emailFailures, []);
    const mail = sender.sent[0];
    assert.deepEqual(mail?.to, ["anna@example.com", "cili@example.com"]);
    assert.deepEqual(mail?.attachments.map((item) => item.filename), ["irat.zip"]);
    assert.match(mail?.text ?? "", /zip nincs kibontva \(A zip kibontott mérete meghaladja a 200 MB-os korlátot\.\)/);
    assert.match(mail?.html ?? "", /zip nincs kibontva/);
  });

  it("ha a zip a csatolási korlátnál is nagyobb, nem csatolja, de megírja a helyét", async () => {
    const { sender } = await processBigZip(1);
    const mail = sender.sent[0];
    assert.deepEqual(mail?.attachments, []);
    assert.match(mail?.text ?? "", /A dokumentum nincs csatolva\./);
    assert.match(mail?.text ?? "", /Méretkorlát vagy hiba miatt nincs csatolva: irat\.zip \(2[,.]0 MB\)/);
    assert.match(mail?.text ?? "", /Az eredeti zip helye: .*Z1/);
  });

  it("a régi (extractError nélküli) index-sor változatlanul feldolgozható", async () => {
    const base = tempDir("regi-index");
    const config = testConfig(base);
    const tarhelyDir = join(config.dataDir, "tarhely");
    writeTarhely(tarhelyDir, [{ eid: "R1", mailbox: "12345678 (Példa Kft)", desc: "Végzés", text: "szöveg" }]);
    const sender = collectingSender();
    await processLetters({
      config,
      companies: [],
      tarhelyDir,
      statePath: join(config.dataDir, "allapot.json"),
      logPath: config.logPath,
      sender,
      proba: false,
      log: () => {}
    });
    assert.doesNotMatch(sender.sent[0]?.text ?? "", /zip nincs kibontva/);
  });
});

describe("szélső esetek: a hibaértesítő feladója", () => {
  it("csak névvel megadott feladónál is címmel megy ki a hibaértesítő (.eml From fejléc)", async () => {
    const config = parseConfig(
      JSON.stringify({
        alapertelmezett_cimzett: "iroda@example.com",
        smtp: { kiszolgalo: "smtp.example.com", felhasznalo: "message@example.com", felado: "Tárhely-figyelő" }
      }),
      join(tempDir("felado"), "beallitasok.json")
    );
    const dir = tempDir("felado-eml");
    const notice = composeNotice(["iroda@example.com"], "Tárhely-figyelő: hiba", ["#121: element is not visible"]);
    await fileSender(dir).send(notice, config.smtp.from);
    const [file] = readdirSync(dir);
    assert.ok(file !== undefined);
    const eml = readFileSync(join(dir, file), "utf8");
    const from = /^From: (.*)$/m.exec(eml)?.[1] ?? "";
    assert.match(from, /<message@example\.com>$/);
    assert.doesNotMatch(from, /^\s*$/);
  });
});
