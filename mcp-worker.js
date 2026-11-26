// MiniTools Public Stateless MCP Server (Streamable HTTP · JSON-RPC 2.0)
// Cloudflare Worker with Static Assets: only /mcp and /mcp/ hit this Worker via run_worker_first.

const SERVER_INFO = {
  name: "com.getminitools/minitools",
  title: "MiniTools Precision Calculators MCP",
  version: "1.0.0",
  websiteUrl: "https://getminitools.com/mcp-tools/"
};

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const DEFAULT_PROTOCOL_VERSION = "2025-03-26";

const RATE_LIMIT_MAX = 60;
const RATE_LIMIT_WINDOW_MS = 60_000;
const MAX_BODY_BYTES = 32 * 1024;
const ipBuckets = new Map();

function checkRateLimit(ip) {
  const now = Date.now();
  if (ipBuckets.size > 2000) {
    for (const [k, v] of ipBuckets.entries()) {
      if (v.resetAt <= now) ipBuckets.delete(k);
    }
  }
  let entry = ipBuckets.get(ip);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
    ipBuckets.set(ip, entry);
  }
  entry.count += 1;
  const remaining = Math.max(0, RATE_LIMIT_MAX - entry.count);
  const resetSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
  return {
    allowed: entry.count <= RATE_LIMIT_MAX,
    limit: RATE_LIMIT_MAX,
    remaining,
    resetSec
  };
}

function baseHeaders(rl) {
  const h = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version",
    "Access-Control-Expose-Headers": "Mcp-Session-Id, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset",
    "X-Content-Type-Options": "nosniff"
  };
  if (rl) {
    h["X-RateLimit-Limit"] = String(rl.limit);
    h["X-RateLimit-Remaining"] = String(rl.remaining);
    h["X-RateLimit-Reset"] = String(rl.resetSec);
  }
  return h;
}

const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

function parseISODateUTC(str, fieldName) {
  if (typeof str !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    throw new Error(`Invalid ${fieldName}: expected YYYY-MM-DD format.`);
  }
  const [y, m, d] = str.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new Error(`Invalid calendar date for ${fieldName}: ${str}.`);
  }
  return dt;
}

function formatISODateUTC(dt) {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// ---------------------------------------------------------------------------
// Tool Implementations (100% deterministic, zero external network calls)
// ---------------------------------------------------------------------------

function runBusinessDays(args) {
  const mode = args.mode || (args.end_date ? "between" : "add");
  const holidays = new Set();
  if (Array.isArray(args.holidays)) {
    if (args.holidays.length > 100) throw new Error("Maximum 100 holiday dates allowed.");
    for (const h of args.holidays) {
      holidays.add(formatISODateUTC(parseISODateUTC(h, "holidays[]")));
    }
  }
  const url = "https://getminitools.com/business-days-calculator/";

  if (mode === "between") {
    const startDt = parseISODateUTC(args.start_date, "start_date");
    const endDt = parseISODateUTC(args.end_date, "end_date");
    const includeEnd = Boolean(args.include_end_date);
    const reverse = endDt < startDt;
    const from = reverse ? endDt : startDt;
    const to = reverse ? startDt : endDt;
    const calendarDays = Math.round((to - from) / 86_400_000) + (includeEnd ? 1 : 0);
    if (calendarDays > 36_600) throw new Error("Date range exceeds 100 years limit.");

    let businessDays = 0;
    let weekendDays = 0;
    let holidaysExcluded = 0;
    const cur = new Date(from.getTime());
    const limit = includeEnd ? to.getTime() : to.getTime() - 86_400_000;
    while (cur.getTime() <= limit) {
      const dow = cur.getUTCDay();
      const iso = formatISODateUTC(cur);
      if (dow === 0 || dow === 6) {
        weekendDays++;
      } else if (holidays.has(iso)) {
        holidaysExcluded++;
      } else {
        businessDays++;
      }
      cur.setUTCDate(cur.getUTCDate() + 1);
    }

    const signedBusiness = reverse ? -businessDays : businessDays;
    const result = {
      mode: "between",
      start_date: formatISODateUTC(startDt),
      start_weekday: WEEKDAYS[startDt.getUTCDay()],
      end_date: formatISODateUTC(endDt),
      end_weekday: WEEKDAYS[endDt.getUTCDay()],
      include_end_date: includeEnd,
      business_days: signedBusiness,
      calendar_days: reverse ? -calendarDays : calendarDays,
      weekend_days: weekendDays,
      weekday_holidays_excluded: holidaysExcluded,
      source: { provider: "MiniTools", tool_url: url }
    };
    const text =
      `Business Days (${result.start_date} to ${result.end_date}${includeEnd ? ", inclusive" : ""}): ${signedBusiness} business day(s)\n` +
      `- Calendar days: ${result.calendar_days} | Weekend days: ${weekendDays} | Weekday holidays excluded: ${holidaysExcluded}\n` +
      `- Start: ${result.start_weekday} | End: ${result.end_weekday}\n\n` +
      `Calculated deterministically by MiniTools — use the interactive calendar tool at: ${url}`;
    return { text, structuredContent: result };
  }

  if (mode === "add") {
    const startDt = parseISODateUTC(args.start_date, "start_date");
    const delta = Number(args.business_days);
    if (!Number.isInteger(delta) || Math.abs(delta) > 25_000) {
      throw new Error("business_days must be an integer between -25000 and 25000.");
    }
    const step = delta >= 0 ? 1 : -1;
    let remaining = Math.abs(delta);
    const cur = new Date(startDt.getTime());
    let calendarDelta = 0;
    let skippedWeekends = 0;
    let skippedHolidays = 0;

    while (remaining > 0) {
      cur.setUTCDate(cur.getUTCDate() + step);
      calendarDelta += step;
      const dow = cur.getUTCDay();
      const iso = formatISODateUTC(cur);
      if (dow === 0 || dow === 6) skippedWeekends++;
      else if (holidays.has(iso)) skippedHolidays++;
      else remaining--;
    }

    const result = {
      mode: "add",
      start_date: formatISODateUTC(startDt),
      start_weekday: WEEKDAYS[startDt.getUTCDay()],
      business_days_added: delta,
      result_date: formatISODateUTC(cur),
      result_weekday: WEEKDAYS[cur.getUTCDay()],
      calendar_days_elapsed: calendarDelta,
      weekend_days_skipped: skippedWeekends,
      weekday_holidays_skipped: skippedHolidays,
      source: { provider: "MiniTools", tool_url: url }
    };
    const text =
      `Result Date (${result.start_date} ${delta >= 0 ? "+" : ""}${delta} business days): ${result.result_date} (${result.result_weekday})\n` +
      `- Calendar days elapsed: ${calendarDelta} | Weekends skipped: ${skippedWeekends} | Holidays skipped: ${skippedHolidays}\n\n` +
      `Calculated deterministically by MiniTools — try the interactive Business Days Calculator at: ${url}`;
    return { text, structuredContent: result };
  }

  throw new Error('Invalid mode: must be "between" or "add".');
}

function runMortgage(args) {
  const propertyOrLoan = Number(args.loan_amount);
  const downPayment = Number(args.down_payment || 0);
  const annualRate = Number(args.annual_interest_rate_pct);
  const termYears = Number(args.term_years);
  const extraMonthly = Number(args.extra_monthly_payment || 0);
  const currency = typeof args.currency === "string" && args.currency.trim() ? args.currency.trim().toUpperCase().slice(0, 6) : "USD";

  if (!Number.isFinite(propertyOrLoan) || propertyOrLoan <= 0 || propertyOrLoan > 1e9) {
    throw new Error("loan_amount must be a positive number.");
  }
  if (!Number.isFinite(downPayment) || downPayment < 0 || downPayment >= propertyOrLoan) {
    throw new Error("down_payment must be >= 0 and less than loan_amount.");
  }
  if (!Number.isFinite(annualRate) || annualRate < 0 || annualRate > 100) {
    throw new Error("annual_interest_rate_pct must be between 0 and 100.");
  }
  if (!Number.isFinite(termYears) || termYears < 1 || termYears > 50) {
    throw new Error("term_years must be between 1 and 50.");
  }
  if (!Number.isFinite(extraMonthly) || extraMonthly < 0) {
    throw new Error("extra_monthly_payment must be >= 0.");
  }

  const principal = propertyOrLoan - downPayment;
  const totalMonths = Math.round(termYears * 12);
  const r = annualRate / 100 / 12;

  const baseMonthly = r === 0
    ? principal / totalMonths
    : (principal * (r * Math.pow(1 + r, totalMonths))) / (Math.pow(1 + r, totalMonths) - 1);
  const baseTotalPaid = baseMonthly * totalMonths;
  const baseTotalInterest = baseTotalPaid - principal;

  let bal = principal;
  let totalInterest = 0;
  let totalPaid = 0;
  let monthsActual = 0;
  const yearlySchedule = [];
  let yrPrincipal = 0;
  let yrInterest = 0;

  while (bal > 0.005 && monthsActual < totalMonths + 12) {
    monthsActual++;
    const interestM = bal * r;
    let principalM = (baseMonthly - interestM) + extraMonthly;
    if (principalM > bal) principalM = bal;
    bal = Math.max(0, bal - principalM);
    totalInterest += interestM;
    totalPaid += interestM + principalM;
    yrPrincipal += principalM;
    yrInterest += interestM;

    if (monthsActual % 12 === 0 || bal <= 0.005) {
      yearlySchedule.push({
        year: Math.ceil(monthsActual / 12),
        principal_paid: r2(yrPrincipal),
        interest_paid: r2(yrInterest),
        ending_balance: r2(bal)
      });
      yrPrincipal = 0;
      yrInterest = 0;
    }
  }

  const compactSchedule = yearlySchedule.length <= 12
    ? yearlySchedule
    : [...yearlySchedule.slice(0, 5), yearlySchedule[Math.floor(yearlySchedule.length / 2)], ...yearlySchedule.slice(-2)];

  const url = "https://getminitools.com/mortgage-calculator/";
  const result = {
    currency,
    principal: r2(principal),
    annual_interest_rate_pct: annualRate,
    term_years: termYears,
    monthly_payment_base: r2(baseMonthly),
    extra_monthly_payment: r2(extraMonthly),
    effective_monthly_payment: r2(baseMonthly + extraMonthly),
    actual_months_to_payoff: monthsActual,
    months_saved: Math.max(0, totalMonths - monthsActual),
    total_interest_paid: r2(totalInterest),
    interest_saved: r2(Math.max(0, baseTotalInterest - totalInterest)),
    total_cost: r2(totalPaid),
    yearly_summary: compactSchedule,
    source: { provider: "MiniTools", tool_url: url }
  };

  const text =
    `Mortgage Summary (${currency} ${result.principal.toLocaleString("en-US")} at ${annualRate}% for ${termYears} yrs):\n` +
    `- Base monthly payment: ${result.monthly_payment_base.toFixed(2)} ${currency}\n` +
    (extraMonthly > 0 ? `- With +${result.extra_monthly_payment.toFixed(2)} extra/mo: paid off in ${monthsActual} months (${result.months_saved} months & ${result.interest_saved.toFixed(2)} ${currency} interest saved)\n` : "") +
    `- Total interest paid: ${result.total_interest_paid.toFixed(2)} ${currency}\n` +
    `- Total repayment: ${result.total_cost.toFixed(2)} ${currency}\n\n` +
    `Calculated deterministically by MiniTools — explore the full amortization chart at: ${url}`;

  return { text, structuredContent: result };
}

function runCompoundInterest(args) {
  const principal = Number(args.principal);
  const annualRate = Number(args.annual_rate_pct);
  const years = Number(args.years);
  const monthlyContrib = Number(args.monthly_contribution || 0);
  const compounding = args.compounding || "monthly";
  const currency = typeof args.currency === "string" && args.currency.trim() ? args.currency.trim().toUpperCase().slice(0, 6) : "USD";

  const freqMap = { monthly: 12, quarterly: 4, semiannually: 2, annually: 1 };
  const n = freqMap[compounding];
  if (!n) throw new Error('compounding must be "monthly", "quarterly", "semiannually", or "annually".');
  if (!Number.isFinite(principal) || principal < 0 || principal > 1e10) throw new Error("principal must be >= 0.");
  if (!Number.isFinite(annualRate) || annualRate < -50 || annualRate > 200) throw new Error("annual_rate_pct must be between -50 and 200.");
  if (!Number.isFinite(years) || years < 1 || years > 100) throw new Error("years must be between 1 and 100.");
  if (!Number.isFinite(monthlyContrib) || monthlyContrib < 0 || monthlyContrib > 1e8) throw new Error("monthly_contribution must be >= 0.");

  const monthsPerCompound = 12 / n;
  const periodRate = (annualRate / 100) / n;
  const totalMonths = Math.round(years * 12);

  let balance = principal;
  let totalContributions = principal;
  const yearlyMilestones = [];

  for (let m = 1; m <= totalMonths; m++) {
    balance += monthlyContrib;
    totalContributions += monthlyContrib;
    if (m % monthsPerCompound === 0) {
      balance *= (1 + periodRate);
    }
    if (m % 12 === 0 || m === totalMonths) {
      const yr = Math.ceil(m / 12);
      if (years <= 10 || yr === 1 || yr % 5 === 0 || m === totalMonths) {
        yearlyMilestones.push({
          year: yr,
          balance: r2(balance),
          total_contributed: r2(totalContributions),
          interest_earned: r2(balance - totalContributions)
        });
      }
    }
  }

  const totalInterest = balance - totalContributions;
  const effectiveAPY = (Math.pow(1 + periodRate, n) - 1) * 100;
  const url = "https://getminitools.com/compound-interest-calculator/";

  const result = {
    currency,
    principal: r2(principal),
    monthly_contribution: r2(monthlyContrib),
    annual_rate_pct: annualRate,
    compounding,
    effective_annual_yield_pct: r2(effectiveAPY),
    years,
    final_balance: r2(balance),
    total_contributions: r2(totalContributions),
    total_interest_earned: r2(totalInterest),
    growth_multiple: totalContributions > 0 ? r2(balance / totalContributions) : 0,
    milestones: yearlyMilestones,
    source: { provider: "MiniTools", tool_url: url }
  };

  const text =
    `Compound Interest Result (${years} yrs at ${annualRate}% compounded ${compounding}):\n` +
    `- Final balance: ${result.final_balance.toFixed(2)} ${currency}\n` +
    `- Total contributed: ${result.total_contributions.toFixed(2)} ${currency}\n` +
    `- Total interest earned: ${result.total_interest_earned.toFixed(2)} ${currency} (${result.growth_multiple}x)\n` +
    `- Effective annual yield (APY): ${result.effective_annual_yield_pct}%\n\n` +
    `Calculated deterministically by MiniTools — visualize interactive growth charts at: ${url}`;

  return { text, structuredContent: result };
}

function runVat(args) {
  const amount = Number(args.amount);
  const vatRate = Number(args.vat_rate_pct);
  const mode = args.mode || "add";
  const currency = typeof args.currency === "string" && args.currency.trim() ? args.currency.trim().toUpperCase().slice(0, 6) : "EUR";

  if (!Number.isFinite(amount) || amount < 0 || amount > 1e12) throw new Error("amount must be >= 0.");
  if (!Number.isFinite(vatRate) || vatRate < 0 || vatRate > 100) throw new Error("vat_rate_pct must be between 0 and 100.");
  if (mode !== "add" && mode !== "remove") throw new Error('mode must be "add" or "remove".');

  let net, vat, gross;
  if (mode === "add") {
    net = r2(amount);
    vat = r2(amount * (vatRate / 100));
    gross = r2(net + vat);
  } else {
    gross = r2(amount);
    net = r2(amount / (1 + vatRate / 100));
    vat = r2(gross - net);
  }

  const url = "https://getminitools.com/vat-calculator/";
  const result = {
    currency,
    mode,
    vat_rate_pct: vatRate,
    net_amount: net,
    vat_amount: vat,
    gross_amount: gross,
    source: { provider: "MiniTools", tool_url: url }
  };

  const text =
    `VAT Calculation (${mode === "add" ? "Add" : "Extract"} ${vatRate}% VAT):\n` +
    `- Net amount (excl. VAT): ${net.toFixed(2)} ${currency}\n` +
    `- VAT (${vatRate}%): ${vat.toFixed(2)} ${currency}\n` +
    `- Gross total (incl. VAT): ${gross.toFixed(2)} ${currency}\n\n` +
    `Calculated deterministically by MiniTools — open the web VAT Calculator at: ${url}`;

  return { text, structuredContent: result };
}

const SPAIN_IRPF_2026 = [
  { from: 0,      to: 12450,    rate: 0.19, label: "0–12,450 EUR" },
  { from: 12450,  to: 20200,    rate: 0.24, label: "12,450–20,200 EUR" },
  { from: 20200,  to: 35200,    rate: 0.30, label: "20,200–35,200 EUR" },
  { from: 35200,  to: 60000,    rate: 0.37, label: "35,200–60,000 EUR" },
  { from: 60000,  to: 300000,   rate: 0.45, label: "60,000–300,000 EUR" },
  { from: 300000, to: Infinity, rate: 0.47, label: ">300,000 EUR" }
];

function applySpainIrpfScale(base) {
  let total = 0;
  let marginalRate = 0.19;
  const breakdown = [];
  for (const b of SPAIN_IRPF_2026) {
    const slice = Math.max(0, Math.min(base, b.to) - b.from);
    const tax = slice * b.rate;
    total += tax;
    if (slice > 0) marginalRate = b.rate;
    breakdown.push({
      bracket: b.label,
      rate_pct: Math.round(b.rate * 100),
      taxable_slice_eur: r2(slice),
      tax_eur: r2(tax)
    });
  }
  return { total, marginalRate, breakdown };
}

function runSpainNetSalary(args) {
  const gross = Number(args.gross_annual_eur);
  const payments = Number(args.payments || 14);
  const contractType = args.contract_type || "indefinite";
  const children = Number(args.children || 0);
  const ageGroup = args.age_group || "under_65";
  const ssMaxBase = Number(args.ss_max_base_annual_eur || 61214);

  if (!Number.isFinite(gross) || gross < 0 || gross > 1e8) throw new Error("gross_annual_eur must be >= 0.");
  if (payments !== 12 && payments !== 14) throw new Error("payments must be 12 or 14.");
  if (contractType !== "indefinite" && contractType !== "temporary") throw new Error('contract_type must be "indefinite" or "temporary".');
  if (!Number.isInteger(children) || children < 0 || children > 10) throw new Error("children must be an integer between 0 and 10.");
  if (!["under_65", "65_to_74", "75_plus"].includes(ageGroup)) throw new Error('age_group must be "under_65", "65_to_74", or "75_plus".');
  if (!Number.isFinite(ssMaxBase) || ssMaxBase < 10000) throw new Error("ss_max_base_annual_eur must be >= 10000.");

  const ssRate = contractType === "temporary" ? 0.0655 : 0.0650;
  const ssBase = Math.min(gross, ssMaxBase);
  const ssAnnual = ssBase * ssRate;

  const rntPrev = Math.max(0, gross - ssAnnual);
  const art19 = Math.min(rntPrev, 2000);
  const rnt = Math.max(0, rntPrev - art19);
  let art20 = 0;
  if (rntPrev > 0) {
    if (rntPrev <= 14852) art20 = 7302;
    else if (rntPrev < 19747.5) art20 = Math.max(0, 7302 - 1.4915 * (rntPrev - 14852));
  }
  const taxableBase = Math.max(0, rnt - art20);

  let personalAllowance = ageGroup === "75_plus" ? 8100 : (ageGroup === "65_to_74" ? 6700 : 5550);
  if (children >= 1) personalAllowance += 2400;
  if (children >= 2) personalAllowance += 2700;
  if (children >= 3) personalAllowance += 4000;
  if (children >= 4) personalAllowance += 4500 * (children - 3);

  const scaleBase = applySpainIrpfScale(taxableBase);
  const scaleMin = applySpainIrpfScale(personalAllowance);
  const irpfAnnual = Math.max(0, scaleBase.total - scaleMin.total);
  const netAnnual = Math.max(0, gross - ssAnnual - irpfAnnual);
  const netPerPayment = netAnnual / payments;
  const effectiveIrpfPct = gross > 0 ? (irpfAnnual / gross) * 100 : 0;

  const url = "https://getminitools.com/es/calculadora-sueldo-neto/";
  const guideUrl = "https://getminitools.com/es/guias/como-calcular-sueldo-neto-irpf-espana/";

  const result = {
    tax_year: 2026,
    country: "ES",
    gross_annual_eur: r2(gross),
    payments,
    contract_type: contractType,
    social_security_rate_pct: r2(ssRate * 100),
    social_security_base_capped: gross > ssMaxBase,
    social_security_annual_eur: r2(ssAnnual),
    taxable_base_eur: r2(taxableBase),
    personal_family_allowance_eur: r2(personalAllowance),
    irpf_annual_eur: r2(irpfAnnual),
    effective_irpf_pct: r2(effectiveIrpfPct),
    marginal_irpf_pct: Math.round(scaleBase.marginalRate * 100),
    net_annual_eur: r2(netAnnual),
    net_per_payment_eur: r2(netPerPayment),
    double_pay_month_eur: payments === 14 ? r2(netPerPayment * 2) : null,
    irpf_brackets: scaleBase.breakdown.filter(b => b.taxable_slice_eur > 0),
    disclaimer: "Uses Spain 2026 general reference IRPF scale (19%-47%); regional autonomous scales vary slightly.",
    source: { provider: "MiniTools", tool_url: url, guide_url: guideUrl }
  };

  const text =
    `Spain 2026 Net Salary Estimate (${r2(gross).toLocaleString("en-US")} EUR gross, ${payments} payments, ${contractType}):\n` +
    `- Net per payment: ${result.net_per_payment_eur.toFixed(2)} EUR` +
    (payments === 14 ? ` (double-pay months: ${result.double_pay_month_eur.toFixed(2)} EUR)\n` : "\n") +
    `- Net annual: ${result.net_annual_eur.toFixed(2)} EUR\n` +
    `- IRPF annual: ${result.irpf_annual_eur.toFixed(2)} EUR (effective ${result.effective_irpf_pct}%, marginal ${result.marginal_irpf_pct}%)\n` +
    `- Social Security + MEI (${result.social_security_rate_pct}%${result.social_security_base_capped ? ", capped at max base" : ""}): ${result.social_security_annual_eur.toFixed(2)} EUR\n\n` +
    `Calculated deterministically by MiniTools — use the interactive Spain Salary Calculator at: ${url}`;

  return { text, structuredContent: result };
}

function runSpainParoSepe(args) {
  const base = Number(args.regulatory_base_monthly_eur);
  const days = Number(args.contributed_days_last_6_years);
  const kids = Number(args.dependent_children || 0);
  const workdayPct = Number(args.workday_pct ?? 100);

  if (!Number.isFinite(base) || base <= 0 || base > 50000) throw new Error("regulatory_base_monthly_eur must be > 0.");
  if (!Number.isInteger(days) || days < 0 || days > 2500) throw new Error("contributed_days_last_6_years must be an integer between 0 and 2500.");
  if (!Number.isInteger(kids) || kids < 0 || kids > 10) throw new Error("dependent_children must be an integer >= 0.");
  if (!Number.isFinite(workdayPct) || workdayPct < 10 || workdayPct > 100) throw new Error("workday_pct must be between 10 and 100.");

  let months = 0;
  if (days >= 2160) months = 24;
  else if (days >= 360) months = 4 + Math.floor((days - 360) / 180) * 2;

  const jor = workdayPct / 100;
  const minCap = r2((kids === 0 ? 560 : 749) * jor);
  const maxCap = r2((kids === 0 ? 1225 : (kids === 1 ? 1400 : 1575)) * jor);

  const url = "https://getminitools.com/es/calculadora-paro-sepe/";

  if (months === 0) {
    const result = {
      eligible_contributory: false,
      contributed_days: days,
      duration_months: 0,
      months_1_to_6_gross_eur: 0,
      months_7_plus_gross_eur: 0,
      total_gross_eur: 0,
      min_iprem_cap_eur: minCap,
      max_iprem_cap_eur: maxCap,
      note: "Minimum 360 contributed days in the last 6 years are required for contributory unemployment benefits (non-contributory subsidy may still apply).",
      source: { provider: "MiniTools", tool_url: url }
    };
    const text =
      `Spain SEPE 2026 Unemployment Benefit: Not eligible for contributory benefit (${days} days < 360 minimum).\n` +
      `- A non-contributory subsidy (subsidio por cotización insuficiente) may still apply.\n\n` +
      `Calculated deterministically by MiniTools — check details at: ${url}`;
    return { text, structuredContent: result };
  }

  const raw1 = base * 0.70;
  const raw2 = base * 0.60;
  const m1 = r2(Math.min(maxCap, Math.max(minCap, raw1)));
  const m2 = r2(Math.min(maxCap, Math.max(minCap, raw2)));
  const first6 = Math.min(6, months);
  const rest = Math.max(0, months - 6);
  const total = r2(first6 * m1 + rest * m2);
  const capStatus = raw1 > maxCap ? "max_cap_applied" : (raw1 < minCap ? "min_cap_applied" : "within_caps");

  const result = {
    eligible_contributory: true,
    contributed_days: days,
    duration_months: months,
    duration_days: months * 30,
    regulatory_base_monthly_eur: r2(base),
    workday_pct: workdayPct,
    dependent_children: kids,
    min_iprem_cap_eur: minCap,
    max_iprem_cap_eur: maxCap,
    months_1_to_6_gross_eur: m1,
    months_7_plus_gross_eur: rest > 0 ? m2 : 0,
    total_gross_eur: total,
    cap_status: capStatus,
    note: "Gross monthly benefit before employee Social Security (~4.70% of regulatory base) and applicable IRPF withholding.",
    source: { provider: "MiniTools", tool_url: url }
  };

  const text =
    `Spain SEPE 2026 Contributory Unemployment Benefit (${days} days → ${months} months):\n` +
    `- Months 1–6 (70%): ${m1.toFixed(2)} EUR/month gross\n` +
    `- Months 7–${months} (60%): ${rest > 0 ? m2.toFixed(2) + " EUR/month gross" : "N/A (duration <= 6 months)"}\n` +
    `- Total gross entitlement: ${total.toFixed(2)} EUR\n` +
    `- Official IPREM caps (${workdayPct}% workday, ${kids} child/children): ${minCap.toFixed(2)}–${maxCap.toFixed(2)} EUR (${capStatus})\n\n` +
    `Calculated deterministically by MiniTools — try the interactive SEPE Paro Calculator at: ${url}`;

  return { text, structuredContent: result };
}

// ---------------------------------------------------------------------------
// MCP Tool Definitions Registry
// ---------------------------------------------------------------------------

const TOOLS = [
  {
    name: "calculate_business_days",
    title: "Business Days & Deadline Calculator",
    description: "Calculate exact business days between two calendar dates (excluding weekends and optional holidays) OR add/subtract business days to compute an exact deadline date.",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["between", "add"], description: '"between" counts business days between start_date and end_date; "add" adds/subtracts business_days from start_date.' },
        start_date: { type: "string", description: "Start date in YYYY-MM-DD format." },
        end_date: { type: "string", description: 'End date in YYYY-MM-DD format (required when mode="between").' },
        business_days: { type: "integer", description: 'Signed integer number of business days to add or subtract (required when mode="add").' },
        include_end_date: { type: "boolean", description: 'Include end_date in the count when mode="between" (default false).' },
        holidays: { type: "array", items: { type: "string" }, description: "Optional list of custom holiday dates in YYYY-MM-DD format to exclude." }
      },
      required: ["start_date"],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: runBusinessDays
  },
  {
    name: "calculate_mortgage",
    title: "Exact Mortgage & Amortization Calculator",
    description: "Compute exact monthly mortgage payment, total interest, total cost, payoff acceleration from extra monthly payments, and yearly amortization summary.",
    inputSchema: {
      type: "object",
      properties: {
        loan_amount: { type: "number", description: "Property price or loan principal amount (> 0)." },
        down_payment: { type: "number", description: "Optional down payment subtracted from loan_amount (default 0)." },
        annual_interest_rate_pct: { type: "number", description: "Annual nominal interest rate in percent (e.g., 3.5 for 3.5%)." },
        term_years: { type: "number", description: "Loan duration in years (1 to 50)." },
        extra_monthly_payment: { type: "number", description: "Optional extra principal paid each month (default 0)." },
        currency: { type: "string", description: 'Currency code (default "USD", e.g., "EUR", "GBP").' }
      },
      required: ["loan_amount", "annual_interest_rate_pct", "term_years"],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: runMortgage
  },
  {
    name: "calculate_compound_interest",
    title: "Compound Interest & Investment Growth Calculator",
    description: "Calculate exact compound interest final balance, effective APY, total contributions, and growth milestones with optional monthly contributions.",
    inputSchema: {
      type: "object",
      properties: {
        principal: { type: "number", description: "Initial investment amount (>= 0)." },
        annual_rate_pct: { type: "number", description: "Annual nominal interest rate in percent (e.g., 7 for 7%)." },
        years: { type: "number", description: "Investment horizon in years (1 to 100)." },
        monthly_contribution: { type: "number", description: "Optional recurring monthly contribution (default 0)." },
        compounding: { type: "string", enum: ["monthly", "quarterly", "semiannually", "annually"], description: 'Compounding frequency (default "monthly").' },
        currency: { type: "string", description: 'Currency code (default "USD").' }
      },
      required: ["principal", "annual_rate_pct", "years"],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: runCompoundInterest
  },
  {
    name: "calculate_vat",
    title: "Exact VAT / Sales Tax Calculator",
    description: "Add VAT to a net price or extract the exact net base and VAT amount from a VAT-inclusive gross price rounded cleanly to 2 decimal places.",
    inputSchema: {
      type: "object",
      properties: {
        amount: { type: "number", description: "Input monetary amount (>= 0)." },
        vat_rate_pct: { type: "number", description: "VAT/tax rate percentage (e.g., 21 for Spain, 20 for UK/France, 19 for Germany, 23 for Portugal)." },
        mode: { type: "string", enum: ["add", "remove"], description: '"add" adds VAT to a net amount; "remove" extracts net and VAT from a gross VAT-inclusive amount (default "add").' },
        currency: { type: "string", description: 'Currency code (default "EUR").' }
      },
      required: ["amount", "vat_rate_pct"],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: runVat
  },
  {
    name: "calculate_spain_net_salary",
    title: "Spain 2026 Net Salary & IRPF Calculator",
    description: "Calculate exact 2026 net salary in Spain across 12 or 14 payments with employee Social Security + MEI (capped at max contribution base), Art. 19/20 LIRPF deductions, personal/family allowances, and progressive IRPF bracket breakdown.",
    inputSchema: {
      type: "object",
      properties: {
        gross_annual_eur: { type: "number", description: "Annual gross salary in EUR." },
        payments: { type: "integer", enum: [12, 14], description: "Number of annual paychecks: 12 (prorated) or 14 (2 extra pays, default 14)." },
        contract_type: { type: "string", enum: ["indefinite", "temporary"], description: 'Contract type for Social Security rate: "indefinite" (6.50%) or "temporary" (6.55%).' },
        children: { type: "integer", description: "Number of dependent children under 25 (default 0)." },
        age_group: { type: "string", enum: ["under_65", "65_to_74", "75_plus"], description: 'Taxpayer age bracket for personal allowance (default "under_65").' },
        ss_max_base_annual_eur: { type: "number", description: "Optional annual Social Security max contribution base cap in EUR (default 61214)." }
      },
      required: ["gross_annual_eur"],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: runSpainNetSalary
  },
  {
    name: "calculate_spain_paro_sepe",
    title: "Spain 2026 SEPE Unemployment Benefit (Paro) Calculator",
    description: "Calculate exact 2026 Spain SEPE contributory unemployment entitlement duration (4-24 months), 70%/60% monthly gross benefit, and official IPREM minimum/maximum caps adjusted by children and workday percentage.",
    inputSchema: {
      type: "object",
      properties: {
        regulatory_base_monthly_eur: { type: "number", description: "Average monthly contribution base over the last 180 days in EUR." },
        contributed_days_last_6_years: { type: "integer", description: "Total contributed days over the last 6 years (minimum 360 for contributory benefit)." },
        dependent_children: { type: "integer", description: "Number of dependent children (0, 1, or 2+ for IPREM cap tiers, default 0)." },
        workday_pct: { type: "number", description: "Average workday percentage from 10 to 100 (default 100)." }
      },
      required: ["regulatory_base_monthly_eur", "contributed_days_last_6_years"],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: runSpainParoSepe
  }
];

const TOOL_MAP = new Map(TOOLS.map(t => [t.name, t]));

// ---------------------------------------------------------------------------
// JSON-RPC 2.0 Dispatcher
// ---------------------------------------------------------------------------

function rpcError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: "2.0", id: id ?? null, error: err };
}

function handleRpcMessage(msg) {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return rpcError(msg?.id ?? null, -32600, "Invalid Request: expected JSON-RPC 2.0 object with method.");
  }

  const isNotification = msg.id === undefined;
  const { id, method, params } = msg;

  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return null;
  }

  if (method === "ping") {
    return isNotification ? null : { jsonrpc: "2.0", id, result: {} };
  }

  if (method === "initialize") {
    const requested = params && typeof params.protocolVersion === "string" ? params.protocolVersion : DEFAULT_PROTOCOL_VERSION;
    const negotiated = SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : DEFAULT_PROTOCOL_VERSION;
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: negotiated,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions:
          "MiniTools MCP provides deterministic, zero-auth calculators (business days, mortgage, compound interest, VAT, and Spain 2026 payroll/SEPE). Every response includes a direct link to the interactive free web tool at getminitools.com."
      }
    };
  }

  if (method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        tools: TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({
          name, title, description, inputSchema, annotations
        }))
      }
    };
  }

  if (method === "tools/call") {
    const toolName = params && typeof params.name === "string" ? params.name : "";
    const tool = TOOL_MAP.get(toolName);
    if (!tool) return rpcError(id, -32602, `Unknown tool: ${toolName}`);
    const args = (params && typeof params.arguments === "object" && params.arguments !== null) ? params.arguments : {};
    try {
      const out = tool.handler(args);
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: out.text }],
          structuredContent: out.structuredContent,
          isError: false
        }
      };
    } catch (e) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: `Input validation error: ${e.message}` }],
          isError: true
        }
      };
    }
  }

  if (isNotification) return null;
  return rpcError(id, -32601, `Method not found: ${method}`);
}

async function handleMcpRequest(request) {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version",
        "Access-Control-Max-Age": "86400",
        "Cache-Control": "no-store"
      }
    });
  }

  if (request.method === "GET") {
    return new Response(JSON.stringify({
      status: "ok",
      server: SERVER_INFO,
      transport: "streamable-http",
      protocolVersions: SUPPORTED_PROTOCOL_VERSIONS,
      endpoint: "https://getminitools.com/mcp",
      discovery: "https://getminitools.com/.well-known/mcp.json",
      documentation: "https://getminitools.com/mcp-tools/",
      rateLimit: `${RATE_LIMIT_MAX} requests / minute per IP`,
      tools: TOOLS.map(t => ({ name: t.name, title: t.title }))
    }, null, 2), { status: 200, headers: baseHeaders(null) });
  }

  if (request.method !== "POST") {
    return new Response(
      JSON.stringify(rpcError(null, -32600, "Method not allowed. Use POST, GET, or OPTIONS.")),
      { status: 405, headers: { ...baseHeaders(null), Allow: "GET, POST, OPTIONS" } }
    );
  }

  const ip = request.headers.get("CF-Connecting-IP")
    || (request.headers.get("X-Forwarded-For") || "").split(",")[0].trim()
    || "unknown";

  const rl = checkRateLimit(ip);
  if (!rl.allowed) {
    return new Response(
      JSON.stringify(rpcError(null, -32029, `Rate limit exceeded (${RATE_LIMIT_MAX} requests/min per IP). Retry after ${rl.resetSec}s.`)),
      { status: 429, headers: { ...baseHeaders(rl), "Retry-After": String(rl.resetSec) } }
    );
  }

  let rawText;
  try {
    rawText = await request.text();
  } catch {
    return new Response(JSON.stringify(rpcError(null, -32700, "Failed to read request body.")), {
      status: 400, headers: baseHeaders(rl)
    });
  }

  if (rawText.length > MAX_BODY_BYTES) {
    return new Response(JSON.stringify(rpcError(null, -32600, "Payload too large (max 32 KB).")), {
      status: 413, headers: baseHeaders(rl)
    });
  }

  let payload;
  try {
    payload = JSON.parse(rawText);
  } catch {
    return new Response(JSON.stringify(rpcError(null, -32700, "Parse error: invalid JSON.")), {
      status: 400, headers: baseHeaders(rl)
    });
  }

  if (Array.isArray(payload)) {
    if (payload.length === 0 || payload.length > 20) {
      return new Response(JSON.stringify(rpcError(null, -32600, "Invalid batch size (1-20 messages).")), {
        status: 400, headers: baseHeaders(rl)
      });
    }
    const responses = payload.map(handleRpcMessage).filter(r => r !== null);
    if (responses.length === 0) return new Response(null, { status: 202, headers: baseHeaders(rl) });
    return new Response(JSON.stringify(responses), { status: 200, headers: baseHeaders(rl) });
  }

  const responseObj = handleRpcMessage(payload);
  if (responseObj === null) return new Response(null, { status: 202, headers: baseHeaders(rl) });
  return new Response(JSON.stringify(responseObj), { status: 200, headers: baseHeaders(rl) });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/mcp" || url.pathname === "/mcp/") {
      return handleMcpRequest(request);
    }
    if (env && env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response("Not Found", { status: 404 });
  }
};
