import { getJson, safely } from "../http.js";
import { tool } from "../types.js";

// Public data only. An optional GITHUB_TOKEN raises the rate limit (60/h unauthenticated); it is never required.
const headers = (): Record<string, string> => ({
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
});

const REPO = /^[\w.-]+\/[\w.-]+$/;
const trim = (s: string | null | undefined, n: number) => (s && s.length > n ? `${s.slice(0, n)}…` : s ?? "");

const summarize = (i: any) => ({
  number: i.number,
  title: i.title,
  state: i.state,
  labels: (i.labels ?? []).map((l: any) => l.name),
  author: i.user?.login,
  comments: i.comments,
  reactions: i.reactions?.total_count,
  createdAt: i.created_at,
  updatedAt: i.updated_at,
  url: i.html_url,
  snippet: trim(i.body, 300),
});

export const listIssuesTool = tool<{ repo: string; state?: string; labels?: string; limit?: number }>(
  "list_issues",
  "List issues (not pull requests) of a public GitHub repository, newest first.",
  {
    repo: { type: "string", description: "Repository as owner/name, e.g. github/copilot-sdk" },
    state: { type: "string", description: "Issue state", enum: ["open", "closed", "all"] },
    labels: { type: "string", description: "Comma-separated label filter" },
    limit: { type: "number", description: "Max issues (1-30, default 15)" },
  },
  ["repo"],
  ({ repo, state, labels, limit }) =>
    safely(async () => {
      if (!REPO.test(repo)) return { error: "repo must look like owner/name" };
      const n = Math.min(30, Math.max(1, Math.round(limit ?? 15)));
      const params = new URLSearchParams({ state: state ?? "open", per_page: "100", sort: "created", direction: "desc" });
      if (labels) params.set("labels", labels);
      const items = await getJson<any[]>(`https://api.github.com/repos/${repo}/issues?${params}`, { headers: headers() });
      return { source: "GitHub REST API", repo, issues: items.filter((i) => !i.pull_request).slice(0, n).map(summarize) };
    }),
);

export const getIssueTool = tool<{ repo: string; number: number }>(
  "get_issue",
  "Get one issue with its full body and the first comments.",
  { repo: { type: "string", description: "owner/name" }, number: { type: "number", description: "Issue number" } },
  ["repo", "number"],
  ({ repo, number }) =>
    safely(async () => {
      if (!REPO.test(repo)) return { error: "repo must look like owner/name" };
      const [issue, comments] = await Promise.all([
        getJson<any>(`https://api.github.com/repos/${repo}/issues/${number}`, { headers: headers() }),
        getJson<any[]>(`https://api.github.com/repos/${repo}/issues/${number}/comments?per_page=10`, { headers: headers() }),
      ]);
      return {
        source: "GitHub REST API",
        ...summarize(issue),
        isPullRequest: !!issue.pull_request,
        body: trim(issue.body, 4000),
        firstComments: comments.map((c) => ({ author: c.user?.login, createdAt: c.created_at, body: trim(c.body, 800) })),
      };
    }),
);

export const searchIssuesTool = tool<{ query: string; limit?: number }>(
  "search_issues",
  "Search GitHub issues using GitHub search syntax, e.g. 'repo:github/copilot-sdk is:issue is:open label:bug windows'. Always include is:issue to exclude pull requests.",
  { query: { type: "string", description: "GitHub issue search query" }, limit: { type: "number", description: "Max results (1-30, default 15)" } },
  ["query"],
  ({ query, limit }) =>
    safely(async () => {
      const n = Math.min(30, Math.max(1, Math.round(limit ?? 15)));
      const data = await getJson<any>(`https://api.github.com/search/issues?q=${encodeURIComponent(query)}&per_page=${n}&sort=updated&order=desc`, { headers: headers() });
      return { source: "GitHub Search API", totalCount: data.total_count, issues: data.items.map(summarize) };
    }),
);
