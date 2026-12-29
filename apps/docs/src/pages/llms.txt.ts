import type { APIRoute } from "astro";
import { getCollection, type CollectionEntry } from "astro:content";

type DocEntry = CollectionEntry<"docs">;

type SectionConfig = {
  title: string;
  match: (id: string) => boolean;
  order?: string[];
};

const DEFAULT_SITE = "https://spicetify-creator.sanooj.uk";

const SECTIONS: SectionConfig[] = [
  {
    title: "Docs",
    match: (id) => !id.includes("/"),
    order: ["index", "getting-started", "project-structure"],
  },
  {
    title: "Guides",
    match: (id) => id.startsWith("guides/"),
    order: [
      "guides/extensions",
      "guides/themes",
      "guides/custom-apps",
      "guides/dev-and-hmr",
      "guides/building-and-spicetify",
      "guides/publishing-to-marketplace",
    ],
  },
  {
    title: "Reference",
    match: (id) => id.startsWith("reference/"),
    order: ["reference/cli", "reference/vite-plugin", "reference/environment"],
  },
];

function getOrderIndex(id: string, order?: string[]): number {
  return order ? order.indexOf(id) : -1;
}

function compareByOrder(a: DocEntry, b: DocEntry, order?: string[]): number {
  const ai = getOrderIndex(a.id, order);
  const bi = getOrderIndex(b.id, order);
  if (ai !== -1 && bi !== -1) return ai - bi;
  if (ai !== -1) return -1;
  if (bi !== -1) return 1;
  return a.id.localeCompare(b.id);
}

function sortEntries(entries: DocEntry[], order?: string[]): DocEntry[] {
  return [...entries].sort((a, b) => compareByOrder(a, b, order));
}

function formatEntry(entry: DocEntry, site: string): string {
  const url = `${site}/${entry.id}.md`;
  const desc = entry.data.description?.trim();
  return desc ? `- [${entry.data.title}](${url}): ${desc}` : `- [${entry.data.title}](${url})`;
}

function buildSectionLines(docs: DocEntry[], section: SectionConfig, baseUrl: string): string[] {
  const entries = sortEntries(
    docs.filter((entry) => section.match(entry.id)),
    section.order,
  );
  if (entries.length === 0) return [];
  return ["", `## ${section.title}`, "", ...entries.map((entry) => formatEntry(entry, baseUrl))];
}

function buildLlmsTxt(docs: DocEntry[], baseUrl: string): string {
  const header = [
    "# @spicemod/creator",
    "",
    "> CLI and Vite 8 plugin for building Spicetify extensions, themes, and custom apps.",
    "",
    "Use `@spicemod/creator` to scaffold, develop with HMR, and build Spicetify extensions, themes, and custom apps. Each link below points to the clean Markdown version of that page.",
  ];
  const body = SECTIONS.flatMap((section) => buildSectionLines(docs, section, baseUrl));
  const footer = [
    "",
    "## Optional",
    "",
    `- [Changelog](${baseUrl}/changelog/): Release notes and version history for @spicemod/creator`,
    "- [GitHub Repository](https://github.com/sanoojes/spicetify-creator): Source code, issue tracker, and templates",
    "",
  ];
  return [...header, ...body, ...footer].join("\n");
}

/**
 * Generates `/llms.txt` following the llmstxt.org specification,
 * linking directly to the `.md` endpoints produced by `starlight-md-txt`.
 */
export const GET: APIRoute = async ({ site }) => {
  const baseUrl = (site?.toString() ?? DEFAULT_SITE).replace(/\/$/, "");
  const docs = await getCollection("docs", (entry) => !entry.data.draft);

  return new Response(buildLlmsTxt(docs, baseUrl), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
};
