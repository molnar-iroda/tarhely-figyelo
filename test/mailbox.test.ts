// A postafiók-váltás (mailbox.ts) a portál választójának utánzatán, valódi
// böngészőben. Ha nincs telepített Chromium (pl. a CI-ban), a teszt kimarad.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { type Browser, chromium, type Page } from "playwright";

import type { MailboxRef, SniffedState } from "../src/vendor/tarhely-cli/tarhely/api.ts";
import { switchMailbox } from "../src/vendor/tarhely-cli/tarhely/mailbox.ts";

const COUNT = 130;

interface FakePortal {
  /** Ennyi ideig takarja a betöltésjelző a lapot (ms). */
  readonly spinnerMs?: number;
  /** A választó gombján nincs aria-expanded attribútum. */
  readonly noAriaExpanded?: boolean;
  /** A választás után a lenyíló bezárul, és újra betöltésjelző jön. */
  readonly spinnerAfterSelect?: boolean;
}

function portalHtml(portal: FakePortal): string {
  const options = Array.from(
    { length: COUNT },
    (_, index) =>
      `<li><button id="selectMailboxButton_${index}" onclick="pick(${index})">${10000000 + index} (Cég ${index})</button></li>`
  ).join("");
  return `<!doctype html><html><body style="margin:0">
<header style="height:60px"><button id="mailboxSelectorButton" ${portal.noAriaExpanded === true ? "" : 'aria-expanded="false"'} onclick="toggle()">Postafiók</button></header>
<ul id="menu" style="display:none;position:absolute;top:60px;left:0;width:300px;max-height:200px;overflow-y:auto;margin:0;padding:0;list-style:none">${options}</ul>
<div id="spinner" class="ngx-spinner-overlay" style="position:fixed;inset:0;background:rgba(0,0,0,.3);z-index:1000;${(portal.spinnerMs ?? 0) > 0 ? "" : "display:none"}"></div>
<script>
  const menu = document.getElementById("menu");
  const button = document.getElementById("mailboxSelectorButton");
  function setOpen(open) {
    menu.style.display = open ? "block" : "none";
    ${portal.noAriaExpanded === true ? "" : 'button.setAttribute("aria-expanded", String(open));'}
  }
  function toggle() { setOpen(menu.style.display === "none"); }
  function spin(ms) {
    const spinner = document.getElementById("spinner");
    spinner.style.display = "block";
    setTimeout(() => { spinner.style.display = "none"; }, ms);
  }
  function pick(index) {
    setOpen(false);
    ${portal.spinnerAfterSelect === true ? "spin(1500);" : ""}
    window.switched(index);
  }
  ${(portal.spinnerMs ?? 0) > 0 ? `setTimeout(() => { document.getElementById("spinner").style.display = "none"; }, ${portal.spinnerMs});` : ""}
</script></body></html>`;
}

function mailboxes(): MailboxRef[] {
  return Array.from({ length: COUNT }, (_, index) => ({
    index,
    name: `${10000000 + index} (Cég ${index})`,
    slug: `ceg-${index}`,
    addressId: `addr-${index}`
  }));
}

let browser: Browser | null = null;

before(async () => {
  browser = await chromium.launch().catch(() => null);
});

after(async () => {
  await browser?.close();
});

async function openPortal(portal: FakePortal): Promise<{ page: Page; sniffed: SniffedState; steps: string[] }> {
  assert.ok(browser !== null);
  const page = await browser.newPage({ viewport: { width: 1000, height: 400 } });
  const all = mailboxes();
  const sniffed: SniffedState = { addressId: "addr-0", xsrf: null, mailboxes: all };
  await page.exposeFunction("switched", (index: number) => {
    sniffed.addressId = `addr-${index}`;
  });
  await page.setContent(portalHtml(portal));
  return { page, sniffed, steps: [] };
}

async function switchTo(portal: FakePortal, index: number): Promise<SniffedState> {
  const { page, sniffed, steps } = await openPortal(portal);
  try {
    const mailbox = sniffed.mailboxes[index];
    assert.ok(mailbox !== undefined);
    await switchMailbox(page, sniffed, mailbox, (_kind, ok, message) => steps.push(`${ok}:${message}`));
    return sniffed;
  } finally {
    await page.close();
  }
}

describe("postafiók-váltás a választóban", { timeout: 180_000 }, () => {
  it("a lista végén, görgetés után elérhető postafiókra vált (#121, #129)", async (t) => {
    if (browser === null) {
      t.skip("nincs Chromium");
      return;
    }
    assert.equal((await switchTo({}, 121)).addressId, "addr-121");
    assert.equal((await switchTo({}, COUNT - 1)).addressId, `addr-${COUNT - 1}`);
  });

  it("megvárja a lapot takaró betöltésjelzőt", async (t) => {
    if (browser === null) {
      t.skip("nincs Chromium");
      return;
    }
    assert.equal((await switchTo({ spinnerMs: 2500 }, 103)).addressId, "addr-103");
  });

  it("aria-expanded nélküli választónál is kinyitja a listát és vált", async (t) => {
    if (browser === null) {
      t.skip("nincs Chromium");
      return;
    }
    const started = Date.now();
    assert.equal((await switchTo({ noAriaExpanded: true }, 121)).addressId, "addr-121");
    // nem a fél perces végső tartalékkal, hanem rendes kattintással
    assert.ok(Date.now() - started < 10_000, `túl lassú váltás: ${Date.now() - started} ms`);
  });

  it("egymás utáni váltások, közben betöltésjelzővel (teljes futás utánzata)", async (t) => {
    if (browser === null) {
      t.skip("nincs Chromium");
      return;
    }
    const { page, sniffed } = await openPortal({ spinnerAfterSelect: true });
    try {
      for (const index of [23, 103, 121, 5]) {
        const mailbox = sniffed.mailboxes[index];
        assert.ok(mailbox !== undefined);
        await switchMailbox(page, sniffed, mailbox, () => {});
        assert.equal(sniffed.addressId, `addr-${index}`);
      }
    } finally {
      await page.close();
    }
  });
});
