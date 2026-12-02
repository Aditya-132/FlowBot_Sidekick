import type { Env, RetrievedDocument } from "./types";

function safeFtsQuery(query: string): string {
  return query.toLowerCase().replace(/[^\\p{L}\\p{N}_\\s-]/gu, " ").trim().split(/\\s+/).filter(Boolean).slice(0, 12).map(x => `"${x.replace(/"/g, '""')}"`).join(" OR ");
}

export async function retrieveKnowledge(env: Env, query: string, limit = 6): Promise<RetrievedDocument[]> {
  const fts = safeFtsQuery(query);
  if (!fts) return [];
  const boundedLimit = Math.max(1, Math.min(10, limit));
  const result = await env.DB.prepare(`
    SELECT d.id, d.source_path AS sourcePath, d.title, d.category, d.content,
           bm25(knowledge_fts) AS rank
    FROM knowledge_fts f
    JOIN knowledge_documents d ON d.id = f.document_id
    WHERE knowledge_fts MATCH ?
    ORDER BY rank
    LIMIT ?
  `).bind(fts, boundedLimit).all<{
    id: string; sourcePath: string; title: string; category: string; content: string; rank: number;
  }>();
  return (result.results || []).map(row => ({
    id: row.id, sourcePath: row.sourcePath, title: row.title, category: row.category,
    content: row.content.slice(0, 7000), score: Number(row.rank),
  }));
}

export async function buildKnowledgeContext(env: Env, query: string): Promise<string> {
  const docs = await retrieveKnowledge(env, query);
  const maxChars = Number(env.MAX_CONTEXT_CHARS || 18000);
  let used = 0;
  const sections: string[] = [];
  for (const doc of docs) {
    const section = `[Source: ${doc.sourcePath} | ${doc.title}]\\n${doc.content}`;
    if (used + section.length > maxChars) continue;
    sections.push(section);
    used += section.length;
  }
  return sections.join("\\n\\n---\\n\\n");
}
