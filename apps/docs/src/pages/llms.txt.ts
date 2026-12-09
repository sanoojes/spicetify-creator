import type { APIRoute } from "astro";
import { getCollection, type CollectionEntry } from "astro:content";

const SECTIONS: Array<{
  title: string;
  match: (id: string) => boolean;
  order?: string[];
}> = [
  {
    title: "Docs",
    match: (id) => !id.includes("/") && id !== "index",
    order: ["getting-started", "project-structure"],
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

function sortEntries(
  entries: CollectionEntry<"docs">[],
  order?: string[],
): CollectionEntry<"docs">[] {
  return [...entries].sort((a, b) => {
    const ai = order ? order.indexOf(a.id) : -1;
    const bi = order ? order.indexOf(b.id) : -1;
    if (ai !== -1 && bi !== -1) return ai - bi;
    if (ai !== -1) return -1;
    if (bi !== -1) return 1;
    return a.id.localeCompare(b.id);
  });
}

function formatEntry(entry: CollectionEntry<"docs">, site: string): string {
  const url = `${site}/${entry.id}.md`;
  const desc = entry.data.description?.trim();
  return desc ? `- [${entry.data.title}](${url}): ${desc}` : `- [${entry.data.title}](${url})`;
}

/**
 * Generates `/llms.txt` following the llmstxt.org specification,
 * linking directly to the `.md` endpoints produced by `starlight-md-txt`.
 */
export const GET: APIRoute = async ({ site }) => {
  const baseUrl = (site?.toString() ?? "https://spicetify-creator.sanooj.uk").replace(/\/$/, "");
  const docs = await getCollection("docs", (entry) => !entry.data.draft);

  const lines: string[] = [
    "# @spicemod/creator",
    "",
    "> CLI and Vite 8 plugin for building Spicetify extensions, themes, and custom apps.",
    "",
    "Use `@spicemod/creator` to scaffold, develop with HMR, and build Spicetify extensions, themes, and custom apps. Each link below points to the clean Markdown version of that page.",
  ];

  for (const section of SECTIONS) {
    const entries = sortEntries(
      docs.filter((entry) => section.match(entry.id)),
      section.order,
    );
    if (entries.length === 0) continue;

    lines.push("", `## ${section.title}`, "");
    for (const entry of entries) {
      lines.push(formatEntry(entry, baseUrl));
    }
  }

  lines.push(
    "",
    "## Optional",
    "",
    `- [Changelog](${baseUrl}/changelog/): Release notes and version history for @spicemod/creator`,
    "- [GitHub Repository](https://github.com/sanoojes/spicetify-creator): Source code, issue tracker, and templates",
    "",
  );

  return new Response(lines.join("\n"), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
};
