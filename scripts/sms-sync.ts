/**
 * Mac → FamilyCFO bank-SMS sync.
 *
 * Your iPhone forwards texts to Messages on this Mac. This script reads the new
 * ones from Telebirr (127), CBE and BOA, turns them into transactions with the
 * same parser the app uses, and saves them to your FamilyCFO account. Anything
 * it cannot categorise lands in the app's Inbox for one tap from you.
 *
 *   node --experimental-strip-types scripts/sms-sync.ts --dry-run   # look only, saves nothing, no login
 *   node --experimental-strip-types scripts/sms-sync.ts             # save new transactions
 *
 * Options:  --days N    how far back to look (default 60)
 *           --all       ignore the "already processed" bookmark
 *           --confirm   show what was found and ask before saving
 *
 * Exit codes: 2 = macOS would not let it read Messages, 3 = sign-in failed.
 *
 * Needs:   Full Disk Access for the program that runs it (to read Messages),
 *          and for a real run, your FamilyCFO password stored in the Keychain:
 *            security add-generic-password -s familycfo-sync -a you@example.com -w
 *          plus  FAMILYCFO_EMAIL=you@example.com  in the environment or in
 *          ~/.config/familycfo/sync.json  as  {"email": "you@example.com"}.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSms, type ParsedSms } from "../src/lib/sms-parse.ts";
import { planImport, refFromNotes, toInsert, UNCATEGORIZED, type CategoryRule, type PlannedRow } from "../src/lib/sms-import.ts";

const args = process.argv.slice(2);
const DRY = args.includes("--dry-run");
const ALL = args.includes("--all");
const CONFIRM = args.includes("--confirm");
const daysArg = args.includes("--days") ? Number(args[args.indexOf("--days") + 1]) : NaN;
const DAYS = daysArg > 0 ? daysArg : 60;

// FAMILYCFO_CHAT_DB lets the script be pointed at a test database.
const CHAT_DB = process.env.FAMILYCFO_CHAT_DB ?? join(homedir(), "Library/Messages/chat.db");
const CONFIG_DIR = process.env.FAMILYCFO_CONFIG_DIR ?? join(homedir(), ".config/familycfo");
const CONFIG_FILE = join(CONFIG_DIR, "sync.json");
const STATE_FILE = join(CONFIG_DIR, "sync-state.json");
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");

const APPLE_EPOCH = 978307200; // seconds between 1970-01-01 and 2001-01-01

type Message = { id: number; sender: string; text: string; date: string };

/** An error the launcher can react to by exit code. */
function stop(code: number, message: string): Error {
  const err = new Error(message) as Error & { exitCode?: number };
  err.exitCode = code;
  return err;
}

/**
 * Newer macOS keeps the message text in a binary `attributedBody` blob and
 * leaves `text` empty. The string sits right after the "NSString" marker with
 * a one- or three-byte length prefix.
 */
export function decodeAttributedBody(buf: Buffer): string | null {
  const at = buf.indexOf("NSString");
  if (at < 0) return null;
  let p = at + "NSString".length + 5;
  if (p >= buf.length) return null;
  let len = buf[p];
  if (len === 0x81) { len = buf.readUInt16LE(p + 1); p += 3; }
  else if (len === 0x82) { len = buf.readUInt32LE(p + 1); p += 5; }
  else p += 1;
  if (p + len > buf.length) return null;
  return buf.subarray(p, p + len).toString("utf8");
}

function readMessages(afterId: number): Message[] {
  const since = (Math.floor(Date.now() / 1000) - APPLE_EPOCH - DAYS * 86400) * 1e9;
  const sql = `
    select m.ROWID as id, h.id as sender, m.text as text, hex(m.attributedBody) as body, m.date as date
    from message m join handle h on h.ROWID = m.handle_id
    where m.is_from_me = 0 and m.ROWID > ${Math.floor(afterId)} and m.date > ${since}
      and (h.id = '127' or lower(h.id) like '%telebirr%' or lower(h.id) like '%cbe%'
           or lower(h.id) like '%boa%' or lower(h.id) like '%abyssinia%')
    order by m.ROWID`;
  let out: string;
  try {
    out = execFileSync("sqlite3", ["-readonly", "-json", CHAT_DB, sql], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  } catch (err) {
    const msg = String((err as { stderr?: string }).stderr ?? err);
    if (/authorization denied|unable to open/i.test(msg)) {
      throw stop(
        2,
        "Cannot read Messages. Give Full Disk Access to the program running this script:\n" +
          "  System Settings → Privacy & Security → Full Disk Access → turn on your terminal (or Claude), then run again.",
      );
    }
    throw err;
  }
  const rows = out.trim() ? (JSON.parse(out) as { id: number; sender: string; text: string | null; body: string | null; date: number }[]) : [];
  return rows.flatMap((r) => {
    const text = r.text || (r.body ? decodeAttributedBody(Buffer.from(r.body, "hex")) : null);
    if (!text) return [];
    const date = new Date((r.date / 1e9 + APPLE_EPOCH) * 1000).toISOString().slice(0, 10);
    return [{ id: r.id, sender: r.sender, text, date }];
  });
}

function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(readFileSync(file, "utf8")) as T; } catch { return fallback; }
}

function supabaseConfig(): { url: string; key: string } {
  const env: Record<string, string> = {};
  const envFile = join(REPO, ".env");
  if (existsSync(envFile)) {
    for (const line of readFileSync(envFile, "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
      if (m) env[m[1]] = m[2];
    }
  }
  const url = process.env.VITE_SUPABASE_URL ?? env.VITE_SUPABASE_URL;
  const key = process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? env.VITE_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error(`Supabase URL/key not found — expected them in ${envFile}`);
  return { url, key };
}

async function signIn(url: string, key: string): Promise<{ token: string; userId: string }> {
  const email = process.env.FAMILYCFO_EMAIL ?? readJson<{ email?: string }>(CONFIG_FILE, {}).email;
  if (!email) throw new Error(`No email set. Put {"email": "you@example.com"} in ${CONFIG_FILE}`);
  let password: string;
  try {
    password = execFileSync("security", ["find-generic-password", "-s", "familycfo-sync", "-a", email, "-w"], { encoding: "utf8" }).trim();
  } catch {
    throw new Error(`No password in the Keychain for ${email}. Add it once with:\n  security add-generic-password -s familycfo-sync -a ${email} -w`);
  }
  const res = await fetch(`${url}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: key, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const body = (await res.json()) as { access_token?: string; user?: { id: string }; error_description?: string; msg?: string };
  if (!res.ok || !body.access_token || !body.user) {
    throw stop(3, `Sign-in failed: ${body.error_description ?? body.msg ?? res.status}`);
  }
  return { token: body.access_token, userId: body.user.id };
}

function printPlan(rows: PlannedRow[], skipped: number) {
  const fresh = rows.filter((r) => r.status === "new");
  for (const r of rows) {
    const flag = r.status === "duplicate" ? "saved already" : r.is_self_transfer ? "own transfer" : r.table === "income" ? "income" : r.category;
    console.log(
      `  ${r.date}  ${r.table === "income" ? "+" : "-"}${r.amount.toFixed(2).padStart(11)}  ${r.payment_method.padEnd(4)} ${(r.tx.counterparty ?? "(no name)").slice(0, 32).padEnd(32)}  ${flag}`,
    );
  }
  const review = fresh.filter((r) => r.table === "expenses" && r.category === UNCATEGORIZED).length;
  console.log(`\n${rows.length} transactions read · ${fresh.length} new · ${rows.length - fresh.length} already saved · ${review} would need review · ${skipped} messages were not transactions`);
}

async function main() {
  const state = readJson<{ lastId: number }>(STATE_FILE, { lastId: 0 });
  const messages = readMessages(ALL || DRY ? 0 : state.lastId);
  if (messages.length === 0) { console.log("No new bank messages."); return; }

  const txs: ParsedSms[] = [];
  let skipped = 0;
  for (const m of messages) {
    const r = parseSms(m.text, { sender: m.sender, fallbackDate: m.date });
    if (r.ok && r.tx) txs.push(r.tx); else skipped++;
  }
  const fallbackDate = new Date().toISOString().slice(0, 10);
  const lastId = messages[messages.length - 1].id;

  if (DRY) {
    console.log(`Dry run — nothing is saved, no sign-in. ${messages.length} bank messages from the last ${DAYS} days:\n`);
    printPlan(planImport(txs, { fallbackDate }), skipped);
    return;
  }

  const { url, key } = supabaseConfig();
  const { token, userId } = await signIn(url, key);
  const headers = { apikey: key, Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const get = async <T>(path: string): Promise<T> => {
    const res = await fetch(`${url}/rest/v1/${path}`, { headers });
    if (!res.ok) throw new Error(`${path.split("?")[0]}: ${res.status} ${await res.text()}`);
    return (await res.json()) as T;
  };

  const rules = await get<CategoryRule[]>("category_rules?select=keyword,category,match_type");
  const existingRefs = new Set<string>();
  const refs = [...new Set(txs.flatMap((t) => (t.receiptRef && /^[A-Za-z0-9]+$/.test(t.receiptRef) ? [t.receiptRef] : [])))];
  for (let i = 0; i < refs.length; i += 40) {
    const chunk = refs.slice(i, i + 40);
    const or = encodeURIComponent(`(receipt_ref.in.(${chunk.join(",")}),${chunk.map((r) => `notes.ilike.*${r}*`).join(",")})`);
    for (const table of ["expenses", "income"]) {
      const found = await get<{ receipt_ref: string | null; notes: string | null }[]>(`${table}?select=receipt_ref,notes&or=${or}`);
      for (const row of found) {
        const ref = row.receipt_ref ?? refFromNotes(row.notes);
        if (ref) existingRefs.add(ref);
      }
    }
  }

  const rows = planImport(txs, { existingRefs, rules, fallbackDate });
  const saveBookmark = () => {
    mkdirSync(CONFIG_DIR, { recursive: true });
    writeFileSync(STATE_FILE, JSON.stringify({ lastId }, null, 2));
  };

  if (CONFIRM) {
    console.log("");
    printPlan(rows, skipped);
    const fresh = rows.filter((r) => r.status === "new").length;
    if (fresh === 0) { console.log("\nNothing new to save."); saveBookmark(); return; }
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await rl.question(`\nSave these ${fresh} new transactions?  Enter = yes, n = no: `)).trim().toLowerCase();
    rl.close();
    if (answer.startsWith("n")) { console.log("Nothing saved."); return; }
  }

  let added = 0, dupes = 0;
  const failed: string[] = [];
  for (const row of rows) {
    if (row.status !== "new") { dupes++; continue; }
    const res = await fetch(`${url}/rest/v1/${row.table}`, {
      method: "POST",
      headers: { ...headers, Prefer: "return=minimal" },
      body: JSON.stringify(toInsert(row, userId)),
    });
    if (res.ok) added++;
    else if (res.status === 409) dupes++; // unique receipt reference — already saved
    else failed.push(`${row.date} ${row.amount}: ${res.status} ${await res.text()}`);
  }

  const review = rows.filter((r) => r.status === "new" && r.table === "expenses" && r.category === UNCATEGORIZED).length;
  console.log(`${CONFIRM ? "\nDone:" : new Date().toISOString()}  ${added} saved · ${dupes} already there · ${review} waiting in Inbox · ${skipped} not transactions${failed.length ? ` · ${failed.length} FAILED` : ""}`);
  for (const f of failed) console.error("  failed:", f);

  // Only move the bookmark when everything went in, so a failed row is retried.
  if (failed.length === 0) {
    saveBookmark();
  } else {
    process.exitCode = 1;
  }
}

// Run only when executed directly, so tests can import the decoder.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(String(err instanceof Error ? err.message : err));
    process.exit((err as { exitCode?: number }).exitCode ?? 1);
  });
}
