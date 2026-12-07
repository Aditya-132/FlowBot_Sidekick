import type { Env } from "./types";

const REPO = "Aditya-132/flowbot";
// Index user docs, AI-readable docs, MCP source and canonical block/engine sources.
// Keep the source index broad, but never include secrets, env files or customer data.
const INDEXABLE = /^(README\\.md|MCP\\.md|DEPLOY\\.md|llms\\.txt|llms-full\\.txt|backend\\/(docs\\.js|assistant\\.js|block-catalog\\.js|engine\\.js|plugins\\/mcp\\/.*\\.(js|md))|docs\\/.*\\.(md|mdx)|.*\\.(md|mdx))$/i;

function category(path: string): string {
  if (/block-catalog|assistant|engine/.test(path)) return "block-reference";
  if (/MCP|plugins\\/mcp/.test(path)) return "mcp";
  if (/SIDEKICK|sidekick/i.test(path)) return "sidekick";
  if (/llms/.test(path)) return "ai-reference";
  if (/docs|README|DEPLOY/.test(path)) return "documentation";
  return "source";
}

async function sha256(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}
async function githubJson(url: string): Promise<any> {
  const response = await fetch(url, { headers: { Accept: "application/vnd.github+json", "User-Agent": "FlowBot-Sidekick" } });
  if (!response.ok) throw new Error(`GitHub API returned HTTP ${response.status}`);
  return response.json();
}
async function rawFile(path: string, ref: string): Promise<string> {
  const url = `https://raw.githubusercontent.com/${REPO}/${encodeURIComponent(ref)}/${path.split("/").map(encodeURIComponent).join("/")}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not fetch ${path}: HTTP ${response.status}`);
  return (await response.text()).slice(0, 120000);
}
export async function syncRepository(env: Env, commitSha: string): Promise<{ indexed: number; removed: number }> {
  const tree = await githubJson(`https://api.github.com/repos/${REPO}/git/trees/${commitSha}?recursive=1`);
  if (tree.truncated) throw new Error("GitHub returned a truncated tree; refusing to publish an incomplete index.");
  const files = (tree.tree || []).filter((entry: any) => entry.type === "blob" && INDEXABLE.test(entry.path));
  const runId = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO sync_runs(id,commit_sha,status,files_seen) VALUES(?,?,?,?)").bind(runId, commitSha, "running", files.length).run();
  const generation = crypto.randomUUID();
  let indexed = 0;
  try {
    for (const entry of files) {
      const content = await rawFile(entry.path, commitSha);
      const hash = await sha256(content), id = await sha256(entry.path);
      const title = entry.path.split("/").pop() || entry.path;
      await env.DB.prepare(`INSERT INTO knowledge_documents(id,source_path,title,category,content,content_hash,commit_sha)
        VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(source_path) DO UPDATE SET title=excluded.title,category=excluded.category,
        content=excluded.content,content_hash=excluded.content_hash,commit_sha=excluded.commit_sha,updated_at=CURRENT_TIMESTAMP`)
        .bind(id, entry.path, title, category(entry.path), content, hash, commitSha).run();
      await env.DB.prepare("DELETE FROM knowledge_fts WHERE document_id=?").bind(id).run();
      await env.DB.prepare("INSERT INTO knowledge_fts(document_id,title,content) VALUES(?,?,?)").bind(id, title, content).run();
      indexed++;
    }
    const current = await env.DB.prepare("SELECT source_path FROM knowledge_documents WHERE commit_sha != ?").bind(commitSha).all<{source_path:string}>();
    const validPaths = new Set(files.map((f: any) => f.path));
    let removed = 0;
    for (const row of current.results || []) {
      if (!validPaths.has(row.source_path)) {
        const id = await sha256(row.source_path);
        await env.DB.batch([
          env.DB.prepare("DELETE FROM knowledge_fts WHERE document_id=?").bind(id),
          env.DB.prepare("DELETE FROM knowledge_documents WHERE source_path=?").bind(row.source_path),
        ]);
        removed++;
      }
    }
    await env.DB.batch([
      env.DB.prepare("UPDATE sync_state SET indexed_commit=?,active_generation=?,last_success_at=CURRENT_TIMESTAMP,last_error=NULL WHERE id=1").bind(commitSha, generation),
      env.DB.prepare("UPDATE sync_runs SET status='succeeded',files_indexed=?,completed_at=CURRENT_TIMESTAMP WHERE id=?").bind(indexed, runId),
    ]);
    return { indexed, removed };
  } catch (error) {
    await env.DB.prepare("UPDATE sync_runs SET status='failed',error=?,completed_at=CURRENT_TIMESTAMP WHERE id=?").bind(error instanceof Error ? error.message.slice(0, 500) : "unknown error", runId).run();
    await env.DB.prepare("UPDATE sync_state SET last_error=? WHERE id=1").bind(error instanceof Error ? error.message.slice(0, 500) : "unknown error").run();
    throw error;
  }
}
