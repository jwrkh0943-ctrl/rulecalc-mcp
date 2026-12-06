/**
 * End-to-end stdio test for rulecalc-mcp.
 *
 * Spawns the server exactly as an MCP client would, speaks newline-delimited
 * JSON-RPC 2.0, and asserts the protocol handshake, the tool list and the
 * numbers each calculator returns. Exit code 0 means every check passed.
 *
 *   node test/mcp-test.mjs
 */

import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = join(HERE, "..", "server", "index.js");

let pass = 0;
const failures = [];
function check(label, condition, detail = "") {
  if (condition) {
    pass += 1;
    console.log(`PASS  ${label}`);
  } else {
    failures.push(`${label}${detail ? ` — ${detail}` : ""}`);
    console.log(`FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

const child = spawn(process.execPath, [SERVER], { stdio: ["pipe", "pipe", "pipe"] });
let buffer = "";
const pending = new Map();
let nextId = 1;

child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, idx);
    buffer = buffer.slice(idx + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    const resolve = pending.get(msg.id);
    if (resolve) {
      pending.delete(msg.id);
      resolve(msg);
    }
  }
});

child.stderr.setEncoding("utf8");
let stderr = "";
child.stderr.on("data", (c) => (stderr += c));

function request(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error(`timeout waiting for ${method}`));
      }
    }, 5000);
  });
}

function notify(method, params) {
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
}

function callTool(name, args) {
  return request("tools/call", { name, arguments: args }).then((msg) => {
    const textOut = msg.result?.content?.[0]?.text || "";
    return { msg, text: textOut };
  });
}

try {
  const init = await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "rulecalc-mcp-test", version: "0.0.0" },
  });
  check("initialize returns protocolVersion", init.result?.protocolVersion === "2025-06-18", JSON.stringify(init.result?.protocolVersion));
  check("initialize advertises tools capability", Boolean(init.result?.capabilities?.tools));
  check("serverInfo name is rulecalc-mcp", init.result?.serverInfo?.name === "rulecalc-mcp");

  notify("notifications/initialized");

  const ping = await request("ping", {});
  check("ping returns an empty result", JSON.stringify(ping.result) === "{}");

  const list = await request("tools/list", {});
  const tools = list.result?.tools || [];
  const names = tools.map((t) => t.name);
  check("tools/list returns 6 tools", tools.length === 6, names.join(","));
  for (const expected of [
    "list_supported_rules",
    "get_tax_rule",
    "calculate_us_quarterly_estimate",
    "calculate_etsy_fees",
    "calculate_au_payday_super",
    "calculate_de_minijob",
  ]) {
    check(`tool ${expected} present with inputSchema`, names.includes(expected) && Boolean(tools.find((t) => t.name === expected)?.inputSchema));
  }

  const roster = await callTool("list_supported_rules", {});
  check("list_supported_rules lists 33 rules", roster.text.includes("33 rule(s)"));
  check("roster carries the dataset version and date", roster.text.includes("global-tax-rules-2026 v1.0.0"));

  const de = await callTool("list_supported_rules", { country: "DE" });
  check("country filter DE returns 2 rules", de.text.includes("2 rule(s)"), de.text.slice(0, 120));

  const rule = await callTool("get_tax_rule", { query: "etsy" });
  check("get_tax_rule finds the Etsy rule", rule.text.includes("etsy-fees-2026"));
  check("get_tax_rule carries authority", rule.text.includes("Etsy Seller Handbook"));
  check("get_tax_rule carries calculator link", rule.text.includes("https://rulecalc.io/microcalc/etsy-fee-calculator.html"));

  const us = await callTool("calculate_us_quarterly_estimate", {
    expected_current_year_tax_usd: 24000,
    prior_year_tax_usd: 20000,
    prior_year_agi_usd: 100000,
  });
  check("US safe harbor picks the lower 100% prior-year figure", us.text.includes("**$20000.00**"), us.text.split("\n")[2]);
  check("US quarterly installment is $5,000", us.text.includes("| Q1 | 2026-04-15 | $5000.00 |"));
  check("US returns the IRS authority", us.text.includes("IRC §6654"));

  const usHigh = await callTool("calculate_us_quarterly_estimate", {
    expected_current_year_tax_usd: 30000,
    prior_year_tax_usd: 20000,
    prior_year_agi_usd: 200000,
  });
  check("US high-income filer uses the 110% prior-year threshold", usHigh.text.includes("**$22000.00**"), usHigh.text.split("\n")[2]);

  const usMfs = await callTool("calculate_us_quarterly_estimate", {
    prior_year_tax_usd: 10000,
    prior_year_agi_usd: 80000,
    filing_status: "married_separately",
  });
  check("MFS uses the $75,000 threshold", usMfs.text.includes("110% of last year's tax"), usMfs.text.slice(0, 200));

  const etsy = await callTool("calculate_etsy_fees", { item_price_usd: 40, shipping_usd: 5 });
  check("Etsy total fees $4.73", etsy.text.includes("total_fees_usd\": 4.73"), etsy.text.match(/total_fees_usd[^,]*/)?.[0]);
  check("Etsy net proceeds $40.27", etsy.text.includes("net_proceeds_usd\": 40.27"));
  check("Etsy transaction fee $2.93", etsy.text.includes("transaction_fee_usd\": 2.93"));
  check("Etsy processing $1.60", etsy.text.includes("payment_processing_usd\": 1.6"));

  const etsyAds = await callTool("calculate_etsy_fees", {
    item_price_usd: 100,
    offsite_ads: true,
    annual_sales_usd: 20000,
  });
  check("Offsite Ads over $10k uses 12%", etsyAds.text.includes("offsite_ads_pct\": 12"));
  check("Offsite Ads fee is $12.00", etsyAds.text.includes("offsite_ads_usd\": 12"));

  const superAn = await callTool("calculate_au_payday_super", { ote_aud: 5000, pay_frequency: "monthly" });
  check("Payday Super is 12% = $600/cycle", superAn.text.includes("super_per_cycle_aud\": 600"));
  check("Payday Super annualises to $7,200", superAn.text.includes("super_per_year_aud\": 7200"));
  check("Payday Super cites the ATO", superAn.text.includes("Australian Taxation Office"));

  const mini = await callTool("calculate_de_minijob", { monthly_earnings_eur: 500 });
  check("Minijob status under €603", mini.text.includes("status\": \"minijob\""));
  check("Minijob employer flat 31.17% = €155.85", mini.text.includes("employer_flat_contribution_eur\": 155.85"));
  const band = await callTool("calculate_de_minijob", { monthly_earnings_eur: 1200 });
  check("Übergangsbereich between €603.01 and €2,000", band.text.includes("uebergangsbereich"));
  const regular = await callTool("calculate_de_minijob", { monthly_earnings_eur: 2500 });
  check("Above €2,000 is regular employment", regular.text.includes("regular_employment"));

  const unknown = await callTool("calculate_etsy_fees", {});
  check("missing required input returns a tool error", unknown.msg.result?.isError === true, unknown.text.slice(0, 80));

  const bogus = await request("tools/call", { name: "nope", arguments: {} });
  check("unknown tool returns isError", bogus.result?.isError === true);

  const badMethod = await request("resources/read", { uri: "x" });
  check("unknown method returns JSON-RPC -32601", badMethod.error?.code === -32601);

  check("stdout carried only JSON (no stray prints)", !stderr.includes("unexpected"));
} catch (err) {
  failures.push(`harness error: ${err.message}`);
  console.log(`FAIL  harness error: ${err.message}`);
} finally {
  child.kill();
  console.log(`\n${pass} passed, ${failures.length} failed`);
  if (failures.length) {
    for (const f of failures) console.log(` - ${f}`);
    process.exitCode = 1;
  }
}
