#!/usr/bin/env node
/**
 * rulecalc-mcp — a dependency-free Model Context Protocol (MCP) server for the
 * 2026 country-level tax, payroll and compliance rules maintained by rulecalc.io.
 *
 * Transport: stdio, newline-delimited JSON-RPC 2.0 (MCP stdio transport).
 * Nothing but JSON-RPC messages is ever written to stdout; diagnostics go to stderr.
 *
 * Data: data/rules-2026.json (33 rules, 28 countries + GLOBAL), MIT licensed.
 * Every tool response carries the legal authority and the rulecalc.io calculator
 * link that implements the rule.
 *
 * License: MIT © 2026 rulecalc.io
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATA = join(HERE, "..", "data", "rules-2026.json");
const DATA_PATH = process.env.RULECALC_DATA || DEFAULT_DATA;
const SERVER_NAME = "rulecalc-mcp";
const SERVER_VERSION = "1.0.0";
const SITE = "https://rulecalc.io";
const SUPPORTED_PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

/* ------------------------------------------------------------------ data --- */

function loadDataset() {
  if (!existsSync(DATA_PATH)) {
    throw new Error(`Rule dataset not found at ${DATA_PATH}`);
  }
  const data = JSON.parse(readFileSync(DATA_PATH, "utf8"));
  if (!Array.isArray(data.rules)) throw new Error("Invalid dataset: rules[] missing");
  return data;
}

const DATASET = loadDataset();
const RULES = DATASET.rules;

const COUNTRY_NAMES = {
  AE: "United Arab Emirates", AT: "Austria", AU: "Australia", BE: "Belgium",
  BR: "Brazil", CA: "Canada", CH: "Switzerland", CZ: "Czechia", DE: "Germany",
  DK: "Denmark", ES: "Spain", FI: "Finland", FR: "France", GB: "United Kingdom",
  ID: "Indonesia", IE: "Ireland", IN: "India", IT: "Italy", JP: "Japan",
  KR: "South Korea", MX: "Mexico", MY: "Malaysia", NL: "Netherlands",
  NO: "Norway", NZ: "New Zealand", PH: "Philippines", PL: "Poland",
  PT: "Portugal", RO: "Romania", SA: "Saudi Arabia", SE: "Sweden",
  SG: "Singapore", TW: "Taiwan", US: "United States", GLOBAL: "Global / platform rules",
};

const DISCLAIMER =
  "Informational data, not tax, legal or payroll advice. Rates change — verify against the linked authority before relying on a value.";

/* ------------------------------------------------------------- utilities --- */

/** Money helper: all arithmetic on integer cents so no float drift can appear. */
const cents = (n) => Math.round(Number(n) * 100);
const money = (c) => (c / 100).toFixed(2);
const num = (v) => Number(v);

function ruleById(id) {
  return RULES.find((r) => r.id === id);
}

function requireRule(id) {
  const r = ruleById(id);
  if (!r) throw new Error(`Rule "${id}" is not in the dataset.`);
  return r;
}

function formatRule(rule, { verbose = true } = {}) {
  const head = `### ${rule.title}\n` +
    `- Rule id: ${rule.id}\n` +
    `- Country: ${countryLabel(rule.country)}\n` +
    `- Jurisdiction: ${rule.jurisdiction}\n` +
    `- Topic: ${rule.topic}\n` +
    `- Effective from: ${rule.effectiveFrom}\n` +
    `- Authority: ${rule.authority}\n` +
    `- Calculator: ${rule.calculator}`;
  if (!verbose) return head;
  return `${head}\n\nValues:\n\`\`\`json\n${JSON.stringify(rule.values, null, 2)}\n\`\`\``;
}

function countryLabel(code) {
  return COUNTRY_NAMES[code] ? `${COUNTRY_NAMES[code]} (${code})` : code;
}

function scoringMatch(rule, terms) {
  const haystack = [
    rule.id, rule.country, COUNTRY_NAMES[rule.country] || "", rule.jurisdiction,
    rule.topic, rule.title, rule.authority,
  ].join(" ").toLowerCase();
  let score = 0;
  for (const t of terms) {
    if (!t) continue;
    if (rule.id.toLowerCase() === t || rule.country.toLowerCase() === t) score += 10;
    else if (haystack.includes(toke(t))) score += 3;
  }
  return score;
}

const toke = (t) => t.toLowerCase();

function nextQuarterlyDueDate(dueDates, from = new Date()) {
  const today = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  const next = dueDates.find((d) => new Date(`${d}T00:00:00Z`) >= today);
  return next || null;
}

/* ---------------------------------------------------------------- tools ---- */

const TOOLS = [
  {
    name: "list_supported_rules",
    title: "List supported 2026 tax and compliance rules",
    description:
      "List every 2026 country-level tax, payroll and compliance rule this server knows (country, topic, title, effective date, calculator link). Optional filters by ISO country code or topic. Use this first when you do not know which rule id to ask for.",
    inputSchema: {
      type: "object",
      properties: {
        country: { type: "string", description: "ISO 3166-1 alpha-2 code, e.g. US, DE, JP, or GLOBAL." },
        topic: {
          type: "string",
          description:
            "Topic filter: income-tax, corporate-tax, business-tax, capital-gains, vat, indirect-tax, payroll, social-contributions, social-security, pension, savings, investment-tax, health-insurance, labour, filing, e-invoicing, marketplace-fees, securities.",
        },
      },
      additionalProperties: false,
    },
    handler(args) {
      const country = (args.country || "").toUpperCase();
      const topic = (args.topic || "").toLowerCase();
      const rows = RULES.filter(
        (r) => (!country || r.country === country) && (!topic || r.topic === topic),
      );
      if (!rows.length) {
        return text(
          `No rule matches country=${country || "*"} topic=${topic || "*"}.\n` +
            `Available countries: ${[...new Set(RULES.map((r) => r.country))].sort().join(", ")}`,
        );
      }
      const list = rows
        .map((r) => `| ${r.id} | ${r.country} | ${r.topic} | ${r.title} | ${r.effectiveFrom} | ${r.calculator} |`)
        .join("\n");
      return text(
        `# Supported rules (dataset ${DATASET.datasetId} v${DATASET.version}, as of ${DATASET.asOf})\n\n` +
          `| id | country | topic | title | effective from | calculator |\n` +
          `|---|---|---|---|---|---|\n${list}\n\n` +
          `${rows.length} rule(s). ${DISCLAIMER}\nAll calculators: ${SITE}/`,
      );
    },
  },
  {
    name: "get_tax_rule",
    title: "Get one 2026 tax or compliance rule with its authority",
    description:
      "Look up a single 2026 rule by id (e.g. us-estimated-tax-safe-harbor-2026), ISO country code (US), topic (payroll) or free-text keyword (etsy, minijob, ksef). Returns the values, the legal authority it follows and the rulecalc.io calculator that implements it.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Rule id, country code, topic, or keyword." },
        limit: { type: "integer", minimum: 1, maximum: 20, default: 5, description: "Maximum rules to return." },
      },
      required: ["query"],
      additionalProperties: false,
    },
    handler(args) {
      const terms = String(args.query || "").trim().split(/\s+/).filter(Boolean);
      if (!terms.length) throw new Error("Pass a rule id, country code, topic or keyword as query.");
      const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 20);
      const ranked = RULES
        .map((r) => ({ r, score: scoringMatch(r, terms) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);
      if (!ranked.length) {
        return text(
          `No rule matches "${args.query}".\n` +
            `Call list_supported_rules to see all ${RULES.length} rules.`,
        );
      }
      const body = ranked.map(({ r }) => formatRule(r)).join("\n\n");
      return text(`${body}\n\n---\n${DISCLAIMER}`);
    },
  },
  {
    name: "calculate_us_quarterly_estimate",
    title: "US 1099 quarterly estimated tax (safe harbor)",
    description:
      "Compute the US federal quarterly estimated tax a self-employed filer must pay under the IRC §6654 safe harbor: 90% of the current-year tax, or 100% of last year's tax (110% when prior-year AGI is above $150,000, or $75,000 for married filing separately), whichever is lower. Returns the annual required payment, the four equal installments and the 2026 due dates, with the IRS authority and the calculator link.",
    inputSchema: {
      type: "object",
      properties: {
        expected_current_year_tax_usd: { type: "number", minimum: 0, description: "Your estimate of total 2026 federal tax." },
        prior_year_tax_usd: { type: "number", minimum: 0, description: "Total federal tax on last year's filed return (Form 1040 line 24)." },
        prior_year_agi_usd: { type: "number", minimum: 0, description: "Last year's adjusted gross income, used to pick the 100% or 110% safe harbor." },
        filing_status: {
          type: "string",
          enum: ["single", "married_jointly", "married_separately", "head_of_household"],
          default: "single",
          description: "Filing status; married_separately uses the $75,000 high-income threshold.",
        },
      },
      additionalProperties: false,
    },
    handler(args) {
      const rule = requireRule("us-estimated-tax-safe-harbor-2026");
      const v = rule.values;
      const filing = args.filing_status || "single";
      const highIncomeThreshold = filing === "married_separately"
        ? v.filingStatusHighIncomeThresholdUsd
        : v.highIncomeAgiThresholdUsd;

      const current = args.expected_current_year_tax_usd === undefined ? null : num(args.expected_current_year_tax_usd);
      const prior = args.prior_year_tax_usd === undefined ? null : num(args.prior_year_tax_usd);
      const agi = args.prior_year_agi_usd === undefined ? null : num(args.prior_year_agi_usd);
      if (current === null && prior === null) {
        throw new Error("Provide at least one of expected_current_year_tax_usd or prior_year_tax_usd.");
      }

      const candidates = [];
      if (current !== null) {
        candidates.push({
          basis: `${v.safeHarborCurrentYearPct}% of the 2026 tax estimate`,
          annualCents: Math.round((cents(current) * v.safeHarborCurrentYearPct) / 100),
        });
      }
      let priorPct = null;
      if (prior !== null) {
        const highIncome = agi !== null && agi > highIncomeThreshold;
        priorPct = highIncome ? v.safeHarborPriorYearHighIncomePct : v.safeHarborPriorYearPct;
        candidates.push({
          basis: `${priorPct}% of last year's tax${agi !== null ? ` (prior AGI $${agi.toLocaleString("en-US")} ${highIncome ? ">" : "≤"} $${highIncomeThreshold.toLocaleString("en-US")})` : ""}`,
          annualCents: Math.round((cents(prior) * priorPct) / 100),
        });
      }
      const chosen = candidates.reduce((a, b) => (b.annualCents < a.annualCents ? b : a));
      const annual = chosen.annualCents;
      const base = Math.floor(annual / 4);
      const installments = [base, base, base, annual - base * 3];

      const next = nextQuarterlyDueDate(v.dueDates);
      const rows = v.dueDates
        .map((d, i) => `| Q${i + 1} | ${d} | $${money(installments[i])} |`)
        .join("\n");

      const payload = {
        annual_required_usd: Number(money(annual)),
        quarterly_installment_usd: Number(money(installments[0])),
        installments_usd: installments.map((c) => Number(money(c))),
        due_dates: v.dueDates,
        next_due_date: next,
        safe_harbor_basis: chosen.basis,
        considered: candidates.map((c) => ({ basis: c.basis, annual_usd: Number(money(c.annualCents)) })),
        authority: rule.authority,
        authority_short: "IRS IRC §6654 / Form 1040-ES",
        calculator: rule.calculator,
        disclaimer: DISCLAIMER,
      };

      return text(
        `# US quarterly estimated tax — safe harbor\n\n` +
          `Annual amount you must pay to avoid the underpayment penalty: **$${money(annual)}**\n` +
          `Basis: ${chosen.basis} (the lower of the thresholds you qualify for).\n` +
          `${next ? `Next installment due **${next}**.\n` : ""}\n` +
          `| Installment | Due date | Amount |\n|---|---|---|\n${rows}\n\n` +
          `\`\`\`json\n${JSON.stringify(payload, null, 2)}\n\`\`\`\n\n` +
          `Authority: ${rule.authority}\nCalculator: ${rule.calculator}\n${DISCLAIMER}`,
      );
    },
  },
  {
    name: "calculate_etsy_fees",
    title: "Etsy seller fee stack and net proceeds",
    description:
      "Compute 2026 Etsy seller fees for an order: 6.5% transaction fee, 3% + $0.25 payment processing, $0.20 listing fee and optional Offsite Ads (15%, or 12% once the shop passed $10,000 in 365-day sales). Returns the fee breakdown, total fees and net proceeds, with the Etsy fee policy and the calculator link.",
    inputSchema: {
      type: "object",
      properties: {
        item_price_usd: { type: "number", minimum: 0, description: "Listing price of one item." },
        shipping_usd: { type: "number", minimum: 0, default: 0, description: "Shipping charged to the buyer." },
        quantity: { type: "integer", minimum: 1, default: 1, description: "Number of items in the order." },
        offsite_ads: { type: "boolean", default: false, description: "True when the sale came through an Offsite Ad." },
        annual_sales_usd: { type: "number", minimum: 0, default: 0, description: "Trailing 365-day sales, which decides the 15% or 12% Offsite Ads rate." },
      },
      required: ["item_price_usd"],
      additionalProperties: false,
    },
    handler(args) {
      const rule = requireRule("etsy-fees-2026");
      const v = rule.values;
      if (!Number.isFinite(num(args.item_price_usd)) || num(args.item_price_usd) < 0) {
        throw new Error("item_price_usd is required and must be a number of 0 or more.");
      }
      const qty = Math.max(1, Math.trunc(num(args.quantity || 1)));
      const price = cents(num(args.item_price_usd) * qty);
      const shipping = cents(num(args.shipping_usd || 0));
      const total = price + shipping;

      const listing = cents(v.listingFeeUsd) * qty;
      const transaction = Math.round((total * v.transactionFeePct) / 100);
      const processing = Math.round((total * v.paymentProcessingPct) / 100) + cents(v.paymentProcessingFixedUsd);
      const adsPct = num(args.annual_sales_usd || 0) > 10000 ? v.offsiteAdsPct.over10kUsd : v.offsiteAdsPct.under10kUsd;
      const offsite = args.offsite_ads ? Math.round((total * adsPct) / 100) : 0;
      const fees = listing + transaction + processing + offsite;
      const net = total - fees;

      const payload = {
        order_total_usd: Number(money(total)),
        fees: {
          listing_fee_usd: Number(money(listing)),
          transaction_fee_usd: Number(money(transaction)),
          payment_processing_usd: Number(money(processing)),
          offsite_ads_usd: Number(money(offsite)),
          total_fees_usd: Number(money(fees)),
        },
        net_proceeds_usd: Number(money(net)),
        effective_fee_pct: total ? Number(((fees / total) * 100).toFixed(2)) : 0,
        rates_used: {
          transaction_fee_pct: v.transactionFeePct,
          payment_processing_pct: v.paymentProcessingPct,
          payment_processing_fixed_usd: v.paymentProcessingFixedUsd,
          listing_fee_usd: v.listingFeeUsd,
          offsite_ads_pct: args.offsite_ads ? adsPct : null,
        },
        authority: rule.authority,
        calculator: rule.calculator,
        disclaimer: DISCLAIMER,
      };

      return text(
        `# Etsy fees for this order\n\n` +
          `Order total **$${money(total)}** → fees **$${money(fees)}** (${payload.effective_fee_pct}%) → you keep **$${money(net)}**.\n\n` +
          `| Fee | Amount |\n|---|---|\n` +
          `| Listing fee | $${money(listing)} |\n` +
          `| Transaction fee (${v.transactionFeePct}%) | $${money(transaction)} |\n` +
          `| Payment processing (${v.paymentProcessingPct}% + $${v.paymentProcessingFixedUsd.toFixed(2)}) | $${money(processing)} |\n` +
          `${args.offsite_ads ? `| Offsite Ads (${adsPct}%) | $${money(offsite)} |\n` : ""}\n` +
          `\`\`\`json\n${JSON.stringify(payload, null, 2)}\n\`\`\`\n\n` +
          `Authority: ${rule.authority}\nCalculator: ${rule.calculator}\n${DISCLAIMER}`,
      );
    },
  },
  {
    name: "calculate_au_payday_super",
    title: "Australia Payday Super contribution",
    description:
      "Compute the super guarantee an Australian employer must pay with each pay cycle under Payday Super (12% from 1 July 2026), per-cycle and per year, with the 7-business-day payment deadline and the late-payment charge. Inputs are ordinary time earnings; the ATO authority and the calculator link are returned.",
    inputSchema: {
      type: "object",
      properties: {
        ote_aud: { type: "number", minimum: 0, description: "Ordinary time earnings for one pay cycle in AUD." },
        pay_frequency: {
          type: "string",
          enum: ["weekly", "fortnightly", "monthly", "quarterly"],
          default: "monthly",
          description: "Pay cycle the OTE figure covers.",
        },
      },
      required: ["ote_aud"],
      additionalProperties: false,
    },
    handler(args) {
      const rule = requireRule("au-payday-super-2026");
      const v = rule.values;
      const cycles = { weekly: 52, fortnightly: 26, monthly: 12, quarterly: 4 };
      const freq = args.pay_frequency || "monthly";
      if (!Number.isFinite(num(args.ote_aud)) || num(args.ote_aud) < 0) {
        throw new Error("ote_aud is required and must be a number of 0 or more.");
      }
      const perCycle = cents(num(args.ote_aud));
      const superPerCycle = Math.round((perCycle * v.superGuaranteeRatePct) / 100);
      const superYear = superPerCycle * cycles[freq];
      const oteYear = perCycle * cycles[freq];

      const payload = {
        super_rate_pct: v.superGuaranteeRatePct,
        pay_frequency: freq,
        ote_per_cycle_aud: Number(money(perCycle)),
        super_per_cycle_aud: Number(money(superPerCycle)),
        ote_per_year_aud: Number(money(oteYear)),
        super_per_year_aud: Number(money(superYear)),
        payment_deadline_business_days: v.paymentDeadlineBusinessDays,
        late_payment_charge: v.latePaymentCharge,
        authority: rule.authority,
        calculator: rule.calculator,
        disclaimer: DISCLAIMER,
      };

      return text(
        `# Payday Super (Australia, from 2026-07-01)\n\n` +
          `12% of **$${money(perCycle)}** ordinary time earnings = **$${money(superPerCycle)}** super, ` +
          `payable with that pay cycle (within ${v.paymentDeadlineBusinessDays} business days).\n\n` +
          `\`\`\`json\n${JSON.stringify(payload, null, 2)}\n\`\`\`\n\n` +
          `Late payment: ${v.latePaymentCharge}.\nAuthority: ${rule.authority}\nCalculator: ${rule.calculator}\n${DISCLAIMER}`,
      );
    },
  },
  {
    name: "calculate_de_minijob",
    title: "Germany Minijob limit and employer contribution (2026)",
    description:
      "Check a German monthly salary against the 2026 Minijob limit (€603) and the Übergangsbereich (€603.01–€2,000), and compute the flat employer contribution (31.17% commercial, 14.62% private household). Returns whether the job is a Minijob, the employer cost, and the §8 SGB IV authority with the calculator link.",
    inputSchema: {
      type: "object",
      properties: {
        monthly_earnings_eur: { type: "number", minimum: 0, description: "Gross monthly earnings in EUR." },
        employer_type: {
          type: "string",
          enum: ["commercial", "private_household"],
          default: "commercial",
          description: "Commercial employer or private household.",
        },
      },
      required: ["monthly_earnings_eur"],
      additionalProperties: false,
    },
    handler(args) {
      const rule = requireRule("de-minijob-2026");
      const v = rule.values;
      if (!Number.isFinite(num(args.monthly_earnings_eur)) || num(args.monthly_earnings_eur) < 0) {
        throw new Error("monthly_earnings_eur is required and must be a number of 0 or more.");
      }
      const earn = cents(num(args.monthly_earnings_eur));
      const type = args.employer_type || "commercial";
      const pct = type === "private_household"
        ? v.employerContributionPct.privateHousehold
        : v.employerContributionPct.commercial;

      let status;
      if (earn <= cents(v.minijobMonthlyLimitEur)) status = "minijob";
      else if (earn <= cents(v.transitionalBandToEur)) status = "uebergangsbereich";
      else status = "regular_employment";

      const employerFlat = status === "minijob" ? Math.round((earn * pct) / 100) : null;

      const payload = {
        status,
        minijob_limit_eur: v.minijobMonthlyLimitEur,
        transitional_band: [v.transitionalBandFromEur, v.transitionalBandToEur],
        employer_contribution_pct: pct,
        employer_flat_contribution_eur:
          employerFlat === null ? null : Number(money(employerFlat)),
        authority: rule.authority,
        calculator: rule.calculator,
        disclaimer: DISCLAIMER,
        note:
          status === "uebergangsbereich"
            ? "Inside the Übergangsbereich the employee share is reduced on a sliding formula rather than the flat Minijob rate; use the calculator for the exact split."
            : undefined,
      };

      const verdict = {
        minijob: `€${money(earn)} is within the 2026 Minijob limit (€${v.minijobMonthlyLimitEur}) — employer pays a flat ${pct}% = €${money(employerFlat)}.`,
        uebergangsbereich: `€${money(earn)} is in the Übergangsbereich (€${v.transitionalBandFromEur}–€${v.transitionalBandToEur}); reduced employee contributions apply.`,
        regular_employment: `€${money(earn)} is above €${v.transitionalBandToEur} — regular social insurance applies.`,
      }[status];

      return text(
        `# German Minijob check (2026)\n\n${verdict}\n\n` +
          `\`\`\`json\n${JSON.stringify(payload, null, 2)}\n\`\`\`\n\n` +
          `Authority: ${rule.authority}\nCalculator: ${rule.calculator}\n${DISCLAIMER}`,
      );
    },
  },
];

function text(body) {
  return { content: [{ type: "text", text: body }] };
}

/* ------------------------------------------------------------- protocol --- */

const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));

function toolListPayload() {
  return TOOLS.map(({ name, title, description, inputSchema }) => ({
    name,
    title,
    description,
    inputSchema,
    annotations: { readOnlyHint: true, openWorldHint: false },
  }));
}

function handleMessage(msg) {
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;

  switch (method) {
    case "initialize": {
      const requested = params?.protocolVersion;
      const protocolVersion = SUPPORTED_PROTOCOLS.includes(requested) ? requested : "2025-06-18";
      return {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, title: "RuleCalc 2026 Global Tax & Compliance Rules", version: SERVER_VERSION },
        instructions:
          "Free 2026 tax, payroll and compliance rules for 28 countries plus global platform fees, " +
          "each with its legal authority and the rulecalc.io calculator that implements it. " +
          "Use list_supported_rules to discover what is covered, get_tax_rule for the constants, " +
          "and the calculate_* tools for worked numbers. Values are informational, not tax advice.",
      };
    }
    case "notifications/initialized":
    case "notifications/cancelled":
      return null;
    case "ping":
      return {};
    case "tools/list":
      return { tools: toolListPayload() };
    case "tools/call": {
      const name = params?.name;
      const args = params?.arguments || {};
      const tool = TOOL_MAP.get(name);
      if (!tool) {
        return { content: [{ type: "text", text: `Unknown tool "${name}".` }], isError: true };
      }
      try {
        const result = tool.handler(args);
        return { ...result, isError: false };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
      }
    }
    case "resources/list":
      return { resources: [] };
    case "prompts/list":
      return { prompts: [] };
    default:
      if (isNotification) return null;
      throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
  }
}

function send(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function handleLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    return;
  }
  try {
    const result = handleMessage(msg);
    if (result === null || msg.id === undefined || msg.id === null) return;
    send({ jsonrpc: "2.0", id: msg.id, result });
  } catch (err) {
    if (msg.id === undefined || msg.id === null) return;
    send({ jsonrpc: "2.0", id: msg.id, error: { code: err.code || -32603, message: err.message } });
  }
}

function main() {
  const arg = process.argv[2];
  if (arg === "--version" || arg === "-v") {
    process.stdout.write(`${SERVER_VERSION}\n`);
    return;
  }
  if (arg === "--help" || arg === "-h") {
    process.stdout.write(
      `${SERVER_NAME} ${SERVER_VERSION} — MCP server for 2026 global tax and compliance rules.\n\n` +
        `Usage: npx -y github:jwrkh0943-ctrl/rulecalc-mcp   (stdio transport; run by an MCP client)\n` +
        `Env:   RULECALC_DATA  path to a custom rules JSON file\n` +
        `Tools: ${TOOLS.map((t) => t.name).join(", ")}\n` +
        `Data:  ${DATASET.datasetId} v${DATASET.version} (${RULES.length} rules, as of ${DATASET.asOf})\n` +
        `Site:  ${SITE}\n`,
    );
    return;
  }

  process.stdin.setEncoding("utf8");
  let buffer = "";
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      handleLine(line);
    }
  });
  process.stdin.on("end", () => {
    if (buffer.trim()) handleLine(buffer);
  });
  process.stderr.write(`${SERVER_NAME} ${SERVER_VERSION} ready on stdio (${RULES.length} rules)\n`);
}

main();
