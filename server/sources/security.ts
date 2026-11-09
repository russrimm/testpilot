import { getJson, safely, SourceError } from "../http.js";
import { tool } from "../types.js";

const MSRC = "https://api.msrc.microsoft.com/cvrf/v3.0";
const KEV_URL = "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json";
const EPSS_URL = "https://api.first.org/data/v1/epss";
const NVD_URL = "https://services.nvd.nist.gov/rest/json/cves/2.0";
const CACHE_MS = 60 * 60_000;
const SEVERITY_RANK: Record<string, number> = { Critical: 4, Important: 3, Moderate: 2, Low: 1, None: 0 };

export interface MsrcCve {
  cve: string;
  title: string;
  cvss: number | null;
  severity: string;
  impact: string;
  exploited: boolean;
  publiclyDisclosed: boolean;
  exploitability: string;
  products: string[];
}
interface MsrcRelease { id: string; title: string; initialRelease: string; currentRelease: string; cves: MsrcCve[]; fetchedAt: string }
interface Kev { cveID: string; vendorProject: string; product: string; vulnerabilityName: string; dateAdded: string; dueDate: string; knownRansomwareCampaignUse: string; shortDescription: string }

const cache = new Map<string, { at: number; value: unknown }>();
async function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value as T;
  const value = await load();
  cache.set(key, { at: Date.now(), value });
  return value;
}

async function releaseIndex() {
  const idx = await cached("msrc-index", () => getJson<{ value: { ID: string; DocumentTitle: string; InitialReleaseDate: string; CurrentReleaseDate: string }[] }>(`${MSRC}/updates`, { timeoutMs: 30_000 }));
  return [...idx.value].sort((a, b) => Date.parse(b.InitialReleaseDate) - Date.parse(a.InitialReleaseDate));
}

/** Downloads one CVRF document (up to ~30 MB) and reduces it to a compact per-CVE summary. */
async function loadRelease(id: string): Promise<MsrcRelease> {
  return cached(`msrc-${id}`, async () => {
    const index = await releaseIndex();
    const meta = index.find((r) => r.ID.toLowerCase() === id.toLowerCase());
    if (!meta) throw new SourceError(`MSRC has no release '${id}'. Recent releases: ${index.slice(0, 6).map((r) => r.ID).join(", ")}.`);
    const doc = await getJson<any>(`${MSRC}/cvrf/${meta.ID}`, { timeoutMs: 120_000 });

    const names = new Map<string, string>();
    const walk = (branches: any[] = []) => {
      for (const b of branches) {
        for (const p of [].concat(b.FullProductName ?? [])) names.set((p as any).ProductID, (p as any).Value);
        for (const it of b.Items ?? []) {
          if (it.ProductID) names.set(it.ProductID, it.Value);
          else walk([it]);
        }
      }
    };
    walk(doc.ProductTree?.Branch);
    for (const p of doc.ProductTree?.FullProductName ?? []) names.set(p.ProductID, p.Value);

    const cves: MsrcCve[] = (doc.Vulnerability ?? []).map((v: any) => {
      const threats: any[] = v.Threats ?? [];
      const severities = threats.filter((t) => t.Type === 3).map((t) => t.Description?.Value as string);
      const severity = Object.keys(SEVERITY_RANK).sort((a, b) => SEVERITY_RANK[b] - SEVERITY_RANK[a]).find((s) => severities.includes(s)) ?? "None";
      const exploitStrings: string[] = threats.filter((t) => t.Type === 1).map((t) => t.Description?.Value ?? "");
      const ids = new Set<string>(((v.ProductStatuses ?? []) as any[]).flatMap((s) => s.ProductID ?? []));
      const products = [...new Set([...ids].map((i) => names.get(i)).filter((n): n is string => !!n))];
      const scores = ((v.CVSSScoreSets ?? []) as any[]).map((s) => Number(s.BaseScore)).filter((n) => !Number.isNaN(n));
      return {
        cve: v.CVE,
        title: v.Title?.Value ?? "",
        cvss: scores.length ? Math.max(...scores) : null,
        severity,
        impact: threats.find((t) => t.Type === 0 && t.Description?.Value)?.Description.Value ?? "",
        exploited: exploitStrings.some((s) => /Exploited:Yes/i.test(s)),
        publiclyDisclosed: exploitStrings.some((s) => /Publicly Disclosed:Yes/i.test(s)),
        exploitability: exploitStrings.map((s) => s.match(/Latest Software Release:([^;]+)/)?.[1]?.trim()).find(Boolean) ?? "",
        products,
      };
    });
    return { id: meta.ID, title: meta.DocumentTitle, initialRelease: meta.InitialReleaseDate, currentRelease: meta.CurrentReleaseDate, cves, fetchedAt: new Date().toISOString() };
  });
}

const kevCatalog = () => cached("kev", () => getJson<{ catalogVersion: string; dateReleased: string; count: number; vulnerabilities: Kev[] }>(KEV_URL, { timeoutMs: 30_000 }));

interface Epss { epss: number; percentile: number; date: string }
async function epssFor(cves: string[]): Promise<Map<string, Epss>> {
  const out = new Map<string, Epss>();
  const unique = [...new Set(cves.map((c) => c.toUpperCase()))];
  for (let i = 0; i < unique.length; i += 50) {
    const batch = unique.slice(i, i + 50);
    const res = await cached(`epss-${batch.join(",")}`, () => getJson<{ data: { cve: string; epss: string; percentile: string; date: string }[] }>(`${EPSS_URL}?cve=${batch.join(",")}`, { timeoutMs: 20_000 }));
    for (const r of res.data) out.set(r.cve, { epss: Number(r.epss), percentile: Number(r.percentile), date: r.date });
  }
  return out;
}

const productMatches = (haystack: string, needle: string) => {
  const tokens = needle.toLowerCase().split(/[^a-z0-9.]+/).filter((t) => t.length > 1);
  const h = haystack.toLowerCase();
  return tokens.length > 0 && tokens.every((t) => h.includes(t));
};

const publicMsrc = (c: MsrcCve, productLimit = 5) => ({ ...c, products: c.products.slice(0, productLimit), moreProducts: Math.max(0, c.products.length - productLimit) });

export const msrcReleaseTool = tool<{ release?: string; product?: string; severity?: string; exploitedOnly?: boolean; limit?: number }>(
  "get_msrc_release",
  "Microsoft Security Response Center monthly security update (CVRF). Returns counts by severity, how many CVEs are exploited or publicly disclosed, and the top CVEs sorted by exploited, disclosed, then CVSS. Filter by product name (e.g. 'Windows Server 2022', 'Exchange'). Defaults to the latest release.",
  {
    release: { type: "string", description: "Release ID such as 2026-Oct. Omit for the most recent." },
    product: { type: "string", description: "Only CVEs affecting a product whose name contains these words" },
    severity: { type: "string", description: "Minimum MSRC severity", enum: ["Critical", "Important", "Moderate", "Low"] },
    exploitedOnly: { type: "boolean", description: "Only CVEs Microsoft marks as exploited in the wild" },
    limit: { type: "number", description: "Max CVEs to return (default 10, max 25)" },
  },
  [],
  (a) =>
    safely(async () => {
      const rel = await loadRelease(a.release ?? (await releaseIndex())[0].ID);
      const total = rel.cves.length;
      let rows = rel.cves;
      if (a.product) rows = rows.filter((c) => c.products.some((p) => productMatches(p, a.product!)));
      if (a.severity) rows = rows.filter((c) => SEVERITY_RANK[c.severity] >= (SEVERITY_RANK[a.severity!] ?? 0));
      if (a.exploitedOnly) rows = rows.filter((c) => c.exploited);
      const bySeverity: Record<string, number> = {};
      for (const c of rows) bySeverity[c.severity] = (bySeverity[c.severity] ?? 0) + 1;
      const top = [...rows]
        .sort((x, y) => Number(y.exploited) - Number(x.exploited) || Number(y.publiclyDisclosed) - Number(x.publiclyDisclosed) || (y.cvss ?? 0) - (x.cvss ?? 0))
        .slice(0, Math.min(25, Math.max(1, Math.round(a.limit ?? 10))));
      return {
        source: "Microsoft Security Response Center CVRF API (api.msrc.microsoft.com/cvrf/v3.0)",
        release: rel.id,
        title: rel.title,
        initialRelease: rel.initialRelease,
        currentRelease: rel.currentRelease,
        retrievedAt: rel.fetchedAt,
        cvesInRelease: total,
        filters: { product: a.product ?? null, severity: a.severity ?? null, exploitedOnly: !!a.exploitedOnly },
        matching: rows.length,
        exploitedInWild: rows.filter((c) => c.exploited).length,
        publiclyDisclosed: rows.filter((c) => c.publiclyDisclosed).length,
        bySeverity,
        top: top.map((c) => publicMsrc(c)),
        note: "MSRC marks 'exploited' only when exploitation is observed; absence of the flag is not proof of safety. Early releases can contain few CVEs.",
      };
    }),
);

export const kevTool = tool<{ days?: number; vendor?: string; product?: string; ransomwareOnly?: boolean; limit?: number }>(
  "get_cisa_kev",
  "CISA Known Exploited Vulnerabilities catalog: vulnerabilities with confirmed exploitation in the wild, with federal remediation due dates. Filter by days since added, vendor, product or known ransomware use.",
  {
    days: { type: "number", description: "Only entries added in the last N days (default 30)" },
    vendor: { type: "string", description: "Vendor/project name contains, e.g. Microsoft, Cisco, Fortinet" },
    product: { type: "string", description: "Product name contains, e.g. Exchange, Windows" },
    ransomwareOnly: { type: "boolean", description: "Only entries with known ransomware campaign use" },
    limit: { type: "number", description: "Max entries (default 15, max 40)" },
  },
  [],
  (a) =>
    safely(async () => {
      const kev = await kevCatalog();
      const days = Math.max(1, Math.round(a.days ?? 30));
      const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
      let rows = kev.vulnerabilities.filter((v) => v.dateAdded >= since);
      if (a.vendor) rows = rows.filter((v) => productMatches(v.vendorProject, a.vendor!));
      if (a.product) rows = rows.filter((v) => productMatches(`${v.product} ${v.vulnerabilityName}`, a.product!));
      if (a.ransomwareOnly) rows = rows.filter((v) => v.knownRansomwareCampaignUse === "Known");
      rows = rows.sort((x, y) => y.dateAdded.localeCompare(x.dateAdded));
      const byVendor: Record<string, number> = {};
      for (const v of rows) byVendor[v.vendorProject] = (byVendor[v.vendorProject] ?? 0) + 1;
      return {
        source: "CISA Known Exploited Vulnerabilities catalog (cisa.gov)",
        catalogVersion: kev.catalogVersion,
        catalogReleased: kev.dateReleased,
        catalogTotal: kev.count,
        window: { since, days },
        matching: rows.length,
        knownRansomwareUse: rows.filter((v) => v.knownRansomwareCampaignUse === "Known").length,
        topVendors: Object.entries(byVendor).sort((x, y) => y[1] - x[1]).slice(0, 8),
        entries: rows.slice(0, Math.min(40, Math.max(1, Math.round(a.limit ?? 15)))).map((v) => ({
          cve: v.cveID, vendor: v.vendorProject, product: v.product, name: v.vulnerabilityName, dateAdded: v.dateAdded, dueDate: v.dueDate, ransomwareUse: v.knownRansomwareCampaignUse,
        })),
      };
    }),
);

export const epssTool = tool<{ cves: string }>(
  "get_epss",
  "FIRST.org Exploit Prediction Scoring System: the modeled probability (0-1) that each CVE is exploited in the next 30 days, plus its percentile among all CVEs. Up to 50 CVEs, comma-separated.",
  { cves: { type: "string", description: "Comma-separated CVE IDs, e.g. CVE-2024-3400,CVE-2023-4966" } },
  ["cves"],
  (a) =>
    safely(async () => {
      const ids = a.cves.split(/[\s,]+/).filter((c) => /^CVE-\d{4}-\d{4,}$/i.test(c)).slice(0, 50);
      if (!ids.length) return { error: "No valid CVE IDs found. Use the format CVE-YYYY-NNNN." };
      const scores = await epssFor(ids);
      return {
        source: "FIRST.org EPSS API (api.first.org/data/v1/epss)",
        results: ids.map((id) => ({ cve: id.toUpperCase(), ...(scores.get(id.toUpperCase()) ?? { epss: null, note: "No EPSS score published for this CVE" }) })),
      };
    }),
);

export const cveLookupTool = tool<{ cve: string }>(
  "lookup_cve",
  "Full detail for one CVE: NVD description, CVSS, weaknesses and references, plus EPSS, whether it is in the CISA KEV catalog and whether Microsoft lists it in a recent security release.",
  { cve: { type: "string", description: "CVE ID, e.g. CVE-2024-3400" } },
  ["cve"],
  (a) =>
    safely(async () => {
      const id = a.cve.trim().toUpperCase();
      if (!/^CVE-\d{4}-\d{4,}$/.test(id)) return { error: "Use the format CVE-YYYY-NNNN." };
      const [nvd, kev, epss, index] = await Promise.all([
        cached(`nvd-${id}`, () => getJson<any>(`${NVD_URL}?cveId=${id}`, { timeoutMs: 30_000 })),
        kevCatalog(),
        epssFor([id]),
        releaseIndex(),
      ]);
      const c = nvd.vulnerabilities?.[0]?.cve;
      const inKev = kev.vulnerabilities.find((v) => v.cveID === id);
      let msrc: MsrcCve | undefined;
      for (const r of index.slice(0, 2)) {
        msrc = (await loadRelease(r.ID).catch(() => undefined))?.cves.find((x) => x.cve === id);
        if (msrc) break;
      }
      if (!c && !inKev && !msrc) return { error: `${id} was not found in NVD, the CISA KEV catalog or recent MSRC releases.` };
      const metric = c?.metrics?.cvssMetricV31?.[0] ?? c?.metrics?.cvssMetricV40?.[0] ?? c?.metrics?.cvssMetricV30?.[0];
      return {
        source: "NVD API 2.0 + CISA KEV + FIRST.org EPSS + MSRC",
        cve: id,
        nvd: c && {
          published: c.published,
          lastModified: c.lastModified,
          status: c.vulnStatus,
          description: c.descriptions?.find((d: any) => d.lang === "en")?.value,
          cvss: metric && { score: metric.cvssData.baseScore, severity: metric.cvssData.baseSeverity, vector: metric.cvssData.vectorString },
          weaknesses: [...new Set<string>((c.weaknesses ?? []).flatMap((w: any) => w.description.map((d: any) => d.value)))],
          references: (c.references ?? []).slice(0, 5).map((r: any) => r.url),
        },
        epss: epss.get(id) ?? null,
        cisaKev: inKev ? { dateAdded: inKev.dateAdded, dueDate: inKev.dueDate, ransomwareUse: inKev.knownRansomwareCampaignUse, name: inKev.vulnerabilityName } : null,
        msrc: msrc ? publicMsrc(msrc, 8) : null,
      };
    }),
);

type Tier = "P0" | "P1" | "P2" | "P3";
const TIER_ORDER: Tier[] = ["P0", "P1", "P2", "P3"];

export const prioritizePatchesTool = tool<{ software: string; releases?: number }>(
  "prioritize_patches",
  "Build a risk-ranked patch list for the user's installed software. Matches each product against the latest Microsoft security releases and the CISA KEV catalog, scores every hit with EPSS, and assigns P0-P3. P0 = actively exploited (CISA KEV or Microsoft 'Exploited:Yes'); P1 = EPSS >= 10% or critical CVSS with public disclosure; P2 = EPSS >= 1% or CVSS >= 7; P3 = the rest. Pass product names separated by semicolons.",
  {
    software: { type: "string", description: "Semicolon-separated products, e.g. 'Windows Server 2022; Exchange Server 2019; SQL Server 2022'" },
    releases: { type: "number", description: "How many of the most recent MSRC releases to scan (default 2, max 3)" },
  },
  ["software"],
  (a) =>
    safely(async () => {
      const wanted = a.software.split(";").map((s) => s.trim()).filter(Boolean).slice(0, 10);
      if (!wanted.length) return { error: "Provide at least one product name." };
      const index = await releaseIndex();
      const scanned = index.slice(0, Math.min(3, Math.max(1, Math.round(a.releases ?? 2))));
      const releases = await Promise.all(scanned.map((r) => loadRelease(r.ID)));
      const kev = await kevCatalog();

      interface Hit { cve: string; title: string; sources: string[]; cvss: number | null; severity: string; exploited: boolean; kev: Kev | undefined; disclosed: boolean; matchedProduct: string }
      const hits = new Map<string, Hit>();
      const unmatched: string[] = [];
      for (const w of wanted) {
        let matched = false;
        for (const rel of releases) {
          for (const c of rel.cves) {
            const prod = c.products.find((p) => productMatches(p, w));
            if (!prod) continue;
            matched = true;
            const key = `${c.cve}|${w}`;
            const prior = hits.get(key);
            hits.set(key, { cve: c.cve, title: c.title, sources: [...(prior?.sources ?? []), `MSRC ${rel.id}`], cvss: c.cvss, severity: c.severity, exploited: c.exploited || !!prior?.exploited, kev: kev.vulnerabilities.find((k) => k.cveID === c.cve), disclosed: c.publiclyDisclosed, matchedProduct: w });
          }
        }
        for (const k of kev.vulnerabilities) {
          if (!productMatches(`${k.vendorProject} ${k.product}`, w)) continue;
          matched = true;
          const key = `${k.cveID}|${w}`;
          if (!hits.has(key)) hits.set(key, { cve: k.cveID, title: k.vulnerabilityName, sources: ["CISA KEV"], cvss: null, severity: "Unrated", exploited: false, kev: k, disclosed: false, matchedProduct: w });
        }
        if (!matched) unmatched.push(w);
      }

      const candidates = [...hits.values()];
      // Score only the CVEs that could plausibly matter, to keep EPSS calls bounded.
      const worth = candidates
        .filter((h) => h.exploited || h.kev || (h.cvss ?? 0) >= 7 || h.disclosed)
        .sort((x, y) => Number(!!(y.kev || y.exploited)) - Number(!!(x.kev || x.exploited)) || Number(y.disclosed) - Number(x.disclosed) || (y.cvss ?? 0) - (x.cvss ?? 0))
        .slice(0, 200);
      const epss = await epssFor(worth.map((h) => h.cve));

      const scored = worth.map((h) => {
        const e = epss.get(h.cve.toUpperCase());
        const reasons: string[] = [];
        if (h.kev) reasons.push(`CISA KEV (added ${h.kev.dateAdded}, due ${h.kev.dueDate}${h.kev.knownRansomwareCampaignUse === "Known" ? ", ransomware use" : ""})`);
        if (h.exploited) reasons.push("Microsoft reports exploited in the wild");
        if (h.disclosed) reasons.push("publicly disclosed");
        if (e) reasons.push(`EPSS ${(e.epss * 100).toFixed(1)}% (percentile ${(e.percentile * 100).toFixed(0)})`);
        if (h.cvss !== null) reasons.push(`CVSS ${h.cvss}`);
        let tier: Tier = "P3";
        if (h.kev || h.exploited) tier = "P0";
        else if ((e?.epss ?? 0) >= 0.1 || ((h.cvss ?? 0) >= 9 && h.disclosed)) tier = "P1";
        else if ((e?.epss ?? 0) >= 0.01 || (h.cvss ?? 0) >= 7) tier = "P2";
        return { tier, cve: h.cve, product: h.matchedProduct, title: h.title, severity: h.severity, cvss: h.cvss, epss: e?.epss ?? null, reasons, sources: h.sources };
      });
      scored.sort((x, y) => TIER_ORDER.indexOf(x.tier) - TIER_ORDER.indexOf(y.tier) || (y.epss ?? 0) - (x.epss ?? 0) || (y.cvss ?? 0) - (x.cvss ?? 0));

      const tiers = Object.fromEntries(TIER_ORDER.map((t) => [t, scored.filter((s) => s.tier === t).length]));
      return {
        source: "MSRC CVRF + CISA KEV + FIRST.org EPSS",
        requested: wanted,
        msrcReleasesScanned: releases.map((r) => ({ id: r.id, title: r.title, cves: r.cves.length })),
        kevCatalogVersion: kev.catalogVersion,
        cvesMatched: candidates.length,
        cvesScored: scored.length,
        tiers,
        unmatchedProducts: unmatched,
        ranked: scored.slice(0, 25),
        method: "P0 = KEV or MSRC Exploited:Yes. P1 = EPSS >= 10% or CVSS >= 9 and publicly disclosed. P2 = EPSS >= 1% or CVSS >= 7. P3 = remainder (low-severity CVEs below CVSS 7 that are not disclosed are counted but not scored).",
        note: "Product matching is by name words against Microsoft's product tree and CISA's vendor/product fields; always confirm exact build applicability in the Microsoft Update Guide before patching.",
      };
    }),
);
